import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectAllStats } from "../src/stats/hosts";
import { writeSnapshot } from "../src/stats/collect";
import type { AdapterHandle, AdapterRegistry } from "../src/core/types";
import type { AdapterSessionStats, SessionStats } from "../src/stats/types";

let root: string;
let bin: string;
let prevPath: string | undefined;
let prevHome: string | undefined;

function row(id: string, over: Partial<AdapterSessionStats> = {}): AdapterSessionStats {
  return {
    id,
    agent: "claude",
    alias: "main",
    project: "p",
    model: "m",
    started: "2026-12-07T00:00:00.000Z",
    ended: "2026-12-07T01:00:00.000Z",
    messages: 2,
    activeMs: 1000,
    tokens: { total: 5, in: 3, out: 2, cacheRead: null, cacheWrite: null },
    tools: null,
    mcp: null,
    skills: null,
    ...over,
  };
}

/** Fake ssh: logs argv (one arg per line) then behaves per FAKE_SSH_MODE. */
function installFakeSsh(): void {
  const rows = JSON.stringify([{ ...row("remote-1"), host: "main2" }]);
  writeFileSync(
    join(bin, "ssh"),
    `#!/bin/sh
printf '%s\\n' "$@" > "${root}/ssh-argv.txt"
case "$FAKE_SSH_MODE" in
  hang) sleep 30 ;;
  junk) echo "not json at all" ;;
  *) printf '%s' '${rows}' ;;
esac
`,
  );
  chmodSync(join(bin, "ssh"), 0o755);
}

const registry = (): AdapterRegistry => ({
  adapters: [
    {
      agent: "claude",
      alias: "main",
      version: "1",
      listSessions: async () => [],
      getSessionStats: () => [row("local-1")],
    } as AdapterHandle,
  ],
});

const config = (timeout_s = 10) =>
  ({
    agents: [],
    host_name: "main4",
    hosts: [{ name: "main2", ssh: "main2", oas: "/opt/oas/bin/oas", enabled: true, timeout_s }],
  }) as never;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-hosts-")));
  bin = join(root, "bin");
  mkdirSync(bin);
  prevPath = process.env.PATH;
  prevHome = process.env.HOME;
  process.env.HOME = root;
  process.env.PATH = `${bin}:${prevPath}`;
  installFakeSsh();
});
afterEach(() => {
  process.env.PATH = prevPath;
  process.env.HOME = prevHome;
  delete process.env.FAKE_SSH_MODE;
  rmSync(root, { recursive: true, force: true });
});

describe("collectAllStats (T8, G1 G5 G7)", () => {
  test("merges remote rows (host main2) with local rows (host main4); both hosts live", async () => {
    const res = await collectAllStats(config(), registry(), {});
    expect(res.rows.map((r) => `${r.host}:${r.id}`).sort()).toEqual(["main2:remote-1", "main4:local-1"]);
    const states = Object.fromEntries(res.hosts.map((h) => [h.name, h.state]));
    expect(states).toEqual({ main4: "live", main2: "live" });
  });

  test("remote argv carries --local-only and the stats --format rows invocation (G1)", async () => {
    await collectAllStats(config(), registry(), {});
    const argv = readFileSync(join(root, "ssh-argv.txt"), "utf8");
    expect(argv).toContain("--local-only");
    expect(argv).toContain("stats");
    expect(argv).toContain("rows");
  });

  test("a successful pull writes a snapshot for the host", async () => {
    await collectAllStats(config(), registry(), {});
    expect(existsSync(join(root, ".cache", "oas", "stats", "main2.json"))).toBe(true);
  });

  test("localOnly skips ssh entirely", async () => {
    const res = await collectAllStats(config(), registry(), { localOnly: true });
    expect(existsSync(join(root, "ssh-argv.txt"))).toBe(false);
    expect(res.rows.every((r) => r.host === "main4")).toBe(true);
  });

  test("hanging ssh with timeout_s 1 returns < 3 s with local rows and the stale cache", async () => {
    const cached: SessionStats[] = [{ ...row("cached-1"), host: "main2" }];
    writeSnapshot("main2", cached);
    process.env.FAKE_SSH_MODE = "hang";
    const t0 = Date.now();
    const res = await collectAllStats(config(1), registry(), {});
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(res.rows.some((r) => r.id === "local-1")).toBe(true);
    expect(res.rows.some((r) => r.id === "cached-1")).toBe(true);
    const h = res.hosts.find((x) => x.name === "main2")!;
    expect(h.state).toBe("stale");
    expect(h.savedAt).not.toBeNull();
  });

  test("hang with no snapshot gives state offline and no remote rows", async () => {
    process.env.FAKE_SSH_MODE = "hang";
    const res = await collectAllStats(config(1), registry(), {});
    expect(res.hosts.find((x) => x.name === "main2")!.state).toBe("offline");
    expect(res.rows.map((r) => r.host)).toEqual(["main4"]);
  });

  test("non-JSON stdout marks the host stale and keeps local rows", async () => {
    writeSnapshot("main2", [{ ...row("cached-1"), host: "main2" }]);
    process.env.FAKE_SSH_MODE = "junk";
    const res = await collectAllStats(config(), registry(), {});
    expect(res.hosts.find((x) => x.name === "main2")!.state).toBe("stale");
    expect(res.rows.some((r) => r.id === "local-1")).toBe(true);
  });

  test("quoted-argv injection in the remote oas path creates no file", async () => {
    const marker = join(root, "pwned");
    const cfg = {
      agents: [],
      host_name: "main4",
      hosts: [{ name: "main2", ssh: "main2", oas: `/x'; touch ${marker} #`, enabled: true, timeout_s: 5 }],
    } as never;
    await collectAllStats(cfg, registry(), {});
    expect(existsSync(marker)).toBe(false);
  });
});
