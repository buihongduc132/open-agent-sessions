import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { HostEntry } from "../src/config/types";
import type { SessionSummary } from "../src/core/types";
import {
  SSH_BASE_ARGS,
  buildRemoteCommand,
  defaultCacheDir,
  hostMsg,
  mergeRows,
  pullHost,
  pullHosts,
  readCache,
  runRemote,
  shellQuote,
  writeCache,
  type HostResult,
} from "../src/core/hosts";
import { hostRow, makeFakeSsh } from "./helpers/run-cli";

const MAIN2: HostEntry = { name: "main2", ssh: "bhd-main2", oas: "/home/fake/.oas/bin/oas", enabled: true, timeout_s: 120 };
const OTHER: HostEntry = { name: "box3", ssh: "bhd-box3", oas: "/home/fake/.oas/bin/oas", enabled: true, timeout_s: 120 };

let work: string;
let sshBin: string;
let cacheDir: string;
let log: string;
let stdoutFile: string;
const SAVED: Record<string, string | undefined> = {};
const ENV_KEYS = ["FAKE_SSH_LOG", "FAKE_SSH_MODE", "FAKE_SSH_MODE_bhd_main2", "FAKE_SSH_MODE_bhd_box3", "FAKE_SSH_STDOUT_FILE", "FAKE_SSH_STDOUT_FILE_bhd_main2", "FAKE_SSH_STDOUT_FILE_bhd_box3", "XDG_CACHE_HOME"];

function row(id: string, ts: string, extra: Record<string, unknown> = {}): SessionSummary {
  return { ...hostRow(id, ts), storage: "jsonl", ...extra } as unknown as SessionSummary;
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "oas-hosts-core-"));
  sshBin = join(makeFakeSsh(join(work, "bin")), "ssh");
  cacheDir = join(work, "cache");
  log = join(work, "ssh.log");
  stdoutFile = join(work, "out.json");
  writeFileSync(stdoutFile, JSON.stringify([hostRow("r1", "2026-03-01T00:00:00Z")]));
  for (const k of ENV_KEYS) SAVED[k] = process.env[k];
  process.env.FAKE_SSH_LOG = log;
  process.env.FAKE_SSH_MODE = "ok";
  process.env.FAKE_SSH_STDOUT_FILE = stdoutFile;
  delete process.env.FAKE_SSH_MODE_bhd_main2;
  delete process.env.FAKE_SSH_MODE_bhd_box3;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(work, { recursive: true, force: true });
});

describe("shellQuote [C1][G6]", () => {
  test("wraps in single quotes and escapes embedded single quote", () => {
    expect(shellQuote("abc")).toBe("'abc'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });

  test("escapes ' ; $() and newline: sh -c cannot run injected command", () => {
    const marker = join(tmpdir(), `oas-x-${Math.random().toString(36).slice(2)}`);
    const nasty = [`'; touch ${marker} #`, `$(touch ${marker})`, `\`touch ${marker}\``, `a\ntouch ${marker}\nb`];
    for (const arg of nasty) {
      const r = spawnSync("sh", ["-c", "echo " + shellQuote(arg)], { encoding: "utf8" });
      expect(r.stdout).toBe(arg + "\n");
      expect(existsSync(marker)).toBe(false);
    }
  });
});

describe("buildRemoteCommand [C2][C8][G1][G2]", () => {
  test("argv = ssh + exact base flags + target + one quoted command string with --local-only", () => {
    const argv = buildRemoteCommand(MAIN2, ["session", "list"], ["--limit", "5"]);
    expect(argv.slice(0, 5)).toEqual(["ssh", ...SSH_BASE_ARGS, "bhd-main2"].slice(0, 5));
    expect(argv.slice(1, 5)).toEqual(["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"]);
    expect(argv[5]).toBe("bhd-main2");
    expect(argv.length).toBe(7);
    expect(argv[6]).toBe(`PATH="$HOME/.bun/bin:$PATH" timeout -k 10 120 '/home/fake/.oas/bin/oas' 'session' 'list' --local-only '--limit' '5'`);
  });

  test("uses absolute host.oas, never bare oas", () => {
    const cmd = buildRemoteCommand(MAIN2, ["session", "read"], ["x"])[6];
    expect(cmd).toContain(` '/home/fake/.oas/bin/oas' `);
  });

  test("prefixes remote PATH with $HOME/.bun/bin (non-interactive ssh lacks bun)", () => {
    const cmd = buildRemoteCommand(MAIN2, ["session", "list"], [])[6];
    expect(cmd.startsWith(`PATH="$HOME/.bun/bin:$PATH" `)).toBe(true);
  });

  test("remote oas self-terminates at host.timeout_s (ssh kill leaves no orphan; INC main2 OOM 2026-12-08)", () => {
    const cmd = buildRemoteCommand({ ...MAIN2, timeout_s: 300 }, ["session", "list"], [])[6];
    expect(cmd.startsWith(`PATH="$HOME/.bun/bin:$PATH" timeout -k 10 300 '/home/fake/.oas/bin/oas' `)).toBe(true);
  });

  test("hostile args stay inside single quotes", () => {
    const cmd = buildRemoteCommand(MAIN2, ["session", "search"], ["--text", `'; touch /tmp/x #`])[6];
    expect(cmd).toContain(shellQuote(`'; touch /tmp/x #`));
    expect(cmd).toContain("--local-only");
  });
});

describe("cache [C14][G10]", () => {
  test("defaultCacheDir honours XDG_CACHE_HOME", () => {
    process.env.XDG_CACHE_HOME = "/tmp/xdg-oas-test";
    expect(defaultCacheDir()).toBe("/tmp/xdg-oas-test/oas/hosts");
  });

  test("writeCache -> readCache roundtrip, file 0600 dir 0700", () => {
    const rows = [row("a", "2026-03-01T00:00:00Z")];
    writeCache("main2", rows, cacheDir);
    const got = readCache("main2", cacheDir);
    expect(got?.rows).toEqual(rows);
    expect(Number.isNaN(Date.parse(got!.ts))).toBe(false);
    expect(statSync(join(cacheDir, "main2.json")).mode & 0o777).toBe(0o600);
    expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
  });

  test("readCache returns null when absent", () => {
    expect(readCache("nope", cacheDir)).toBeNull();
  });

  test("successful pull writes cache with mode 0600", async () => {
    const res = await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    expect(res.ok).toBe(true);
    expect(statSync(join(cacheDir, "main2.json")).mode & 0o777).toBe(0o600);
    expect(readCache("main2", cacheDir)?.rows.map((r) => r.id)).toEqual(["r1"]);
  });
});

describe("runRemote", () => {
  test("passthrough stdout and exit code; never throws on ssh down", async () => {
    const ok = await runRemote(MAIN2, ["session", "read"], ["id1"], { sshBin });
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout).toContain("r1");
    process.env.FAKE_SSH_MODE = "down";
    const down = await runRemote(MAIN2, ["session", "read"], ["id1"], { sshBin });
    expect(down.exitCode).toBe(255);
    expect(down.stderr).toContain("Could not resolve hostname");
  });

  test("records ssh argv with --local-only and absolute oas", async () => {
    await runRemote(MAIN2, ["session", "list"], ["--limit", "5"], { sshBin });
    const argv = readFileSync(log, "utf8");
    expect(argv).toContain("BatchMode=yes");
    expect(argv).toContain("ConnectTimeout=5");
    expect(argv).toContain("--local-only");
    expect(argv).toContain("/home/fake/.oas/bin/oas");
    expect(argv).toContain("--limit");
  });

  test("hang => killed after timeout_s, non-zero exit, timed-out stderr", async () => {
    process.env.FAKE_SSH_MODE = "hang";
    const t0 = Date.now();
    const r = await runRemote({ ...MAIN2, timeout_s: 1 }, ["session", "list"], [], { sshBin });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain(hostMsg.timedOut("main2", 1));
  }, 15000);
});

describe("pullHost", () => {
  test("tags rows with host and passes --limit unchanged in remote argv [C11]", async () => {
    const res = await pullHost(MAIN2, ["session", "list"], ["--limit", "5"], { cacheDir, sshBin });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.rows.map((r) => r.host)).toEqual(["main2"]);
    const argv = readFileSync(log, "utf8").split("\n");
    const i = argv.indexOf("--END--");
    expect(argv[i - 1]).toContain(`'--limit' '5'`);
    expect(argv[i - 1]).toContain("--local-only");
  });

  test("garbage stdout => ok:false error exactly `main2: remote oas returned non-JSON output` [C4][G5]", async () => {
    process.env.FAKE_SSH_MODE = "garbage";
    const res = await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("main2: remote oas returned non-JSON output");
    const merged = mergeRows([], [res]);
    expect(merged.warnings).toEqual(["host main2: remote oas returned non-JSON output"]);
  });

  test("down, no cache => unreachable warning, no cache field [C5]", async () => {
    process.env.FAKE_SSH_MODE = "down";
    const res = await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("main2: unreachable");
      expect(res.cache).toBeUndefined();
    }
    expect(mergeRows([], [res]).warnings).toEqual(["host main2: unreachable"]);
  });

  test("down + cache => rows stale:true and `host main2: unreachable, showing cache from <ts>` [C5][C6][G8]", async () => {
    await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    process.env.FAKE_SSH_MODE = "down";
    const res = await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    expect(res.ok).toBe(false);
    if (res.ok || !res.cache) throw new Error("expected cache on failed pull");
    const merged = mergeRows([], [res]);
    expect(merged.rows.length).toBe(1);
    expect(merged.rows[0].stale).toBe(true);
    expect(merged.rows[0].host).toBe("main2");
    expect(merged.warnings).toEqual([`host main2: unreachable, showing cache from ${res.cache.ts}`]);
  });

  test("hang => returns after timeout_s with cache or warning [C3]", async () => {
    process.env.FAKE_SSH_MODE = "hang";
    const t0 = Date.now();
    const res = await pullHost({ ...MAIN2, timeout_s: 1 }, ["session", "list"], [], { cacheDir, sshBin });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("main2");
    expect(mergeRows([], [res]).warnings.length).toBe(1);
  }, 15000);

  test("nonzero-exit-valid-json keeps rows and yields a warning [Review Focus 5]", async () => {
    process.env.FAKE_SSH_MODE = "exit1";
    const res = await pullHost(MAIN2, ["session", "list"], [], { cacheDir, sshBin });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.rows.map((r) => r.id)).toEqual(["r1"]);
    const merged = mergeRows([], [res]);
    expect(merged.rows.length).toBe(1);
    expect(merged.warnings.length).toBe(1);
    expect(merged.warnings[0]).toContain("main2");
  });
});

describe("pullHosts [C3]", () => {
  test("parallel, input order, one hanging host does not break the other", async () => {
    process.env.FAKE_SSH_MODE_bhd_box3 = "hang";
    const t0 = Date.now();
    const res = await pullHosts([MAIN2, { ...OTHER, timeout_s: 1 }], ["session", "list"], [], { cacheDir, sshBin });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(res.map((r) => r.host)).toEqual(["main2", "box3"]);
    expect(res[0].ok).toBe(true);
    expect(res[1].ok).toBe(false);
  }, 15000);
});

describe("mergeRows [C7][C11][G3][G4]", () => {
  const local = [row("l1", "2026-03-03T00:00:00Z", { host: "main4" }), row("same", "2026-03-01T00:00:00Z", { host: "main4" })];
  const remote: HostResult = {
    host: "main2",
    ok: true,
    rows: [row("r1", "2026-03-04T00:00:00Z", { host: "main2" }), row("same", "2026-03-02T00:00:00Z", { host: "main2" })],
  };

  test("same id on two hosts => two rows, host differs", () => {
    const { rows } = mergeRows(local, [remote]);
    const same = rows.filter((r) => r.id === "same");
    expect(same.map((r) => r.host).sort()).toEqual(["main2", "main4"]);
  });

  test("sorts updated_at desc across hosts", () => {
    const { rows } = mergeRows(local, [remote]);
    expect(rows.map((r) => `${r.host}:${r.id}`)).toEqual(["main2:r1", "main4:l1", "main2:same", "main4:same"]);
  });

  test("limit applied AFTER merge: 3 newest across hosts, undefined/0 = all", () => {
    expect(mergeRows(local, [remote], 3).rows.map((r) => r.id)).toEqual(["r1", "l1", "same"]);
    expect(mergeRows(local, [remote], 0).rows.length).toBe(4);
    expect(mergeRows(local, [remote]).rows.length).toBe(4);
  });

  test("all-down-no-cache: local rows only, one warning per host [Review Focus 2]", () => {
    const down = (h: string): HostResult => ({ host: h, ok: false, error: hostMsg.unreachable(h) });
    const { rows, warnings } = mergeRows(local, [down("main2"), down("box3")]);
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.host === "main4")).toBe(true);
    expect(warnings).toEqual(["host main2: unreachable", "host box3: unreachable"]);
  });

  test("ok rows are never marked stale", () => {
    expect(mergeRows(local, [remote]).rows.some((r) => r.stale)).toBe(false);
  });

  test("rows without `storage` (remote JSON omits it) are accepted", () => {
    const bare = { id: "z", title: "t", agent: "pi", alias: "pi", message_count: 1, created_at: "2026-03-05T00:00:00Z", updated_at: "2026-03-05T00:00:00Z", host: "main2" };
    const { rows } = mergeRows([], [{ host: "main2", ok: true, rows: [bare as unknown as SessionSummary] }]);
    expect(rows[0].id).toBe("z");
  });
});
