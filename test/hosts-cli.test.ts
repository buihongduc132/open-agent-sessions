import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { Config } from "../src/config/types";
import { hostMsg } from "../src/core/hosts";
import {
  multiHostActive,
  notOnLocalHint,
  selectHosts,
  versionString,
} from "../src/cli/multi-host";
import { hostRow, runCLI, setupMultiHost, type MultiHostEnv } from "./helpers/run-cli";

const T_LOCAL1 = "2026-03-03T00:00:00.000Z";
const T_LOCAL2 = "2026-03-01T00:00:00.000Z";
const T_REMOTE_NEW = "2026-03-04T00:00:00.000Z";
const T_REMOTE_OLD = "2026-03-02T00:00:00.000Z";

let fx: MultiHostEnv | undefined;
afterEach(() => {
  if (fx) rmSync(fx.work, { recursive: true, force: true });
  fx = undefined;
});

function make(opts?: Parameters<typeof setupMultiHost>[0]): MultiHostEnv {
  fx = setupMultiHost(opts ?? { local: [{ id: "loc-1", ts: T_LOCAL1 }, { id: "loc-2", ts: T_LOCAL2 }] });
  fx.setRemote([hostRow("rem-1", T_REMOTE_NEW), hostRow("rem-2", T_REMOTE_OLD)]);
  return fx;
}

async function oas(f: MultiHostEnv, args: string[], extraEnv: Record<string, string> = {}) {
  return runCLI(args, 20000, { cwd: f.work, env: { ...f.env, ...extraEnv } });
}

function sshCalls(f: MultiHostEnv): string[] {
  if (!existsSync(f.sshLog)) return [];
  return readFileSync(f.sshLog, "utf8").split("--END--\n").filter((c) => c.trim().length > 0);
}

/** Control: proves multi-host is live in a hosts-configured fixture, so "no ssh" guards are not vacuous. */
async function expectMultiHostLive(): Promise<void> {
  const c = setupMultiHost({ local: [{ id: "ctl-1", ts: T_LOCAL1 }] });
  try {
    c.setRemote([hostRow("ctl-r", T_REMOTE_NEW)]);
    const r = await runCLI(["session", "list", "--fresh", "--format", "json", "--limit", "0"], 20000, { cwd: c.work, env: c.env });
    expect(JSON.parse(r.stdout).map((x: { host?: string }) => x.host).sort()).toEqual(["main2", "main4"]);
  } finally {
    rmSync(c.work, { recursive: true, force: true });
  }
}

describe("multi-host unit surface (src/cli/multi-host.ts)", () => {
  const cfg: Config = {
    agents: [],
    host_name: "main4",
    hosts: [
      { name: "main2", ssh: "s2", oas: "/a/oas", enabled: true, timeout_s: 120 },
      { name: "off", ssh: "s3", oas: "/b/oas", enabled: false, timeout_s: 120 },
    ],
  };

  test("versionString = `<package version> <sha|unknown>`", () => {
    expect(versionString()).toMatch(/^0\.1\.0 ([0-9a-f]{7,40}|unknown)$/);
  });

  test("multiHostActive: needs enabled host, no --local-only, no OAS_NO_HOSTS [C13]", () => {
    expect(multiHostActive(cfg, { localOnly: false, env: {} })).toBe(true);
    expect(multiHostActive(cfg, { localOnly: true, env: {} })).toBe(false);
    expect(multiHostActive(cfg, { localOnly: false, env: { OAS_NO_HOSTS: "1" } })).toBe(false);
    expect(multiHostActive({ agents: [] }, { localOnly: false, env: {} })).toBe(false);
    expect(multiHostActive({ ...cfg, hosts: [cfg.hosts![1]] }, { localOnly: false, env: {} })).toBe(false);
  });

  test("selectHosts: all / local / name / unknown [C12]", () => {
    expect(selectHosts(cfg, undefined)).toEqual({ hosts: [cfg.hosts![0]], includeLocal: true });
    expect(selectHosts(cfg, "all")).toEqual({ hosts: [cfg.hosts![0]], includeLocal: true });
    expect(selectHosts(cfg, "local")).toEqual({ hosts: [], includeLocal: true });
    expect(selectHosts(cfg, "main2")).toEqual({ hosts: [cfg.hosts![0]], includeLocal: false });
    expect(() => selectHosts(cfg, "nope")).toThrow(hostMsg.unknownHost("nope", ["main2"]));
  });

  test("notOnLocalHint: names hosts, null when none configured [C10]", () => {
    expect(notOnLocalHint(cfg)).toBe("id not on local; try --host main2");
    expect(notOnLocalHint({ agents: [] })).toBeNull();
  });
});

describe("oas session list multi-host (bin level)", () => {
  test("no hosts => legacy json shape, equals --local-only output, zero ssh calls [C13][Review Focus 1]", async () => {
    const f = make({ local: [{ id: "loc-1", ts: T_LOCAL1 }], withHosts: false });
    const legacy = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect(legacy.exitCode).toBe(0);
    const rows = JSON.parse(legacy.stdout);
    expect(rows.length).toBe(1);
    expect("host" in rows[0]).toBe(false);
    const localOnly = await oas(f, ["session", "list", "--format", "json", "--limit", "0", "--local-only"]);
    expect(localOnly.exitCode).toBe(0);
    expect(localOnly.stdout).toBe(legacy.stdout);
    expect(sshCalls(f).length).toBe(0);
    await expectMultiHostLive();
  });

  test("list merges local + main2, each tagged with host [D2]", async () => {
    const f = make();
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string }>;
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.map((x) => `${x.host}:${x.id}`)).toEqual(["main2:rem-1", "main4:loc-1", "main2:rem-2", "main4:loc-2"]);
    const calls = sshCalls(f);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("bhd-main2");
    expect(calls[0]).toContain("--local-only");
    expect(calls[0]).toContain("BatchMode=yes");
  });

  test("--host main2 => only main2 rows; --host local => only local, no ssh; --local-only => only local [D3]", async () => {
    const f = make();
    const m2 = JSON.parse((await oas(f, ["session", "list", "--fresh", "--host", "main2", "--format", "json", "--limit", "0"])).stdout);
    expect(m2.map((x: { host: string }) => x.host)).toEqual(["main2", "main2"]);
    expect(sshCalls(f).length).toBe(1);
    rmSync(f.sshLog, { force: true });
    const loc = JSON.parse((await oas(f, ["session", "list", "--host", "local", "--format", "json", "--limit", "0"])).stdout);
    expect(loc.map((x: { host: string }) => x.host)).toEqual(["main4", "main4"]);
    const lo = JSON.parse((await oas(f, ["session", "list", "--format", "json", "--limit", "0", "--local-only"])).stdout);
    expect(lo.every((x: { host?: string }) => x.host === undefined || x.host === "main4")).toBe(true);
    expect(lo.length).toBe(2);
    expect(sshCalls(f).length).toBe(0);
  });

  test("OAS_NO_HOSTS=1 ignores hosts: legacy shape, no ssh [C13]", async () => {
    const f = make();
    await expectMultiHostLive();
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "0"], { OAS_NO_HOSTS: "1" });
    const rows = JSON.parse(r.stdout);
    expect(rows.length).toBe(2);
    expect("host" in rows[0]).toBe(false);
    expect(sshCalls(f).length).toBe(0);
  });

  test("disabled host => not contacted, legacy shape [C13]", async () => {
    const f = make({
      local: [{ id: "loc-1", ts: T_LOCAL1 }],
      hostsYaml: "hosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/fake/.oas/bin/oas\n    enabled: false\n",
    });
    await expectMultiHostLive();
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect("host" in JSON.parse(r.stdout)[0]).toBe(false);
    expect(sshCalls(f).length).toBe(0);
  });

  test("--host nope => exit 1, stderr lists configured host names, no ssh [C12]", async () => {
    const f = make();
    const r = await oas(f, ["session", "list", "--host", "nope", "--format", "json"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('unknown host "nope"; configured hosts: main2');
    expect(sshCalls(f).length).toBe(0);
  });

  test("--limit 5 with 2 hosts: remote argv forwards --limit 5 AND stdout has the 5 newest across hosts [C11]", async () => {
    const f = make({
      local: [
        { id: "l1", ts: "2026-03-10T00:00:00.000Z" },
        { id: "l2", ts: "2026-03-08T00:00:00.000Z" },
        { id: "l3", ts: "2026-03-06T00:00:00.000Z" },
      ],
    });
    f.setRemote([
      hostRow("r1", "2026-03-09T00:00:00.000Z"),
      hostRow("r2", "2026-03-07T00:00:00.000Z"),
      hostRow("r3", "2026-03-05T00:00:00.000Z"),
      hostRow("r4", "2026-03-04T00:00:00.000Z"),
    ]);
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "5"]);
    expect(r.exitCode).toBe(0);
    const ids = JSON.parse(r.stdout).map((x: { id: string }) => x.id);
    expect(ids).toEqual(["l1", "r1", "l2", "r2", "l3"]);
    const cmd = sshCalls(f)[0].replace(/'/g, "");
    expect(cmd).toMatch(/--limit\n?5|--limit 5/);
    expect(sshCalls(f)[0]).toContain("--local-only");
  });

  test("unicode-title-roundtrip: newline/quotes/emoji survive remote JSON and text render [Review Focus 3]", async () => {
    const f = make();
    const title = 'line1\nsay "hi" 😀 it\'s';
    f.setRemote([hostRow("rem-u", T_REMOTE_NEW, { title })]);
    const j = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    const row = JSON.parse(j.stdout).find((x: { id: string }) => x.id === "rem-u");
    expect(row.title).toBe(title);
    const t = await oas(f, ["session", "list", "--fresh", "--limit", "0"]);
    expect(t.exitCode).toBe(0);
    expect(t.stdout).toContain('say "hi" 😀');
  });

  test("text mode shows `[main2]` host tag on remote rows [Review Focus 4]", async () => {
    const f = make();
    const t = await oas(f, ["session", "list", "--fresh", "--limit", "0"]);
    const line = t.stdout.split("\n").find((l) => l.includes("rem-1"));
    expect(line?.startsWith("[main2] ")).toBe(true);
    expect(t.stdout).not.toContain("(stale)");
  });

  test("text-stale-suffix: down host with prior cache => `(stale)` suffix, no ANSI [Review Focus 4][D6]", async () => {
    const f = make();
    await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    const t = await oas(f, ["session", "list", "--fresh", "--limit", "0"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(t.exitCode).toBe(0);
    const line = t.stdout.split("\n").find((l) => l.includes("rem-1"));
    expect(line?.endsWith(" (stale)")).toBe(true);
    expect(line).not.toContain("\u001b");
  });

  test("down + prior cache: rows stale:true, stderr `host main2: unreachable, showing cache from <ts>`, exit 0 [D6][C6]", async () => {
    const f = make();
    await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string; stale?: boolean }>;
    expect(rows.filter((x) => x.host === "main2").every((x) => x.stale === true)).toBe(true);
    expect(rows.filter((x) => x.host === "main4").every((x) => x.stale === undefined)).toBe(true);
    expect(r.stderr).toMatch(/^host main2: unreachable, showing cache from \S+$/m);
  });

  test("down, no cache: stderr names host, exit 0, local rows present, JSON parses [D5][C5]", async () => {
    const f = make();
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("host main2: unreachable");
    const rows = JSON.parse(r.stdout) as Array<{ host: string }>;
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBe(2);
    expect(rows.every((x) => x.host === "main4")).toBe(true);
  });

  test("garbage remote output: stderr line exactly `host main2: remote oas returned non-JSON output`, local intact, exit 0 [C4]", async () => {
    const f = make();
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE: "garbage" });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toMatch(/^host main2: remote oas returned non-JSON output$/m);
    expect(JSON.parse(r.stdout).length).toBe(2);
  });

  test("remote exit non-zero with valid JSON: rows kept, warning on stderr, exit 0 [Review Focus 5]", async () => {
    const f = make();
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE: "exit1" });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).length).toBe(4);
    expect(r.stderr).toContain("main2");
  });

  test("deprecated `list` shim also fans out", async () => {
    const f = make();
    const r = await oas(f, ["list", "--fresh", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).some((x: { host?: string }) => x.host === "main2")).toBe(true);
  });
});

describe("oas session search multi-host", () => {
  test("search merges hosts the same way, remote argv carries search + --local-only", async () => {
    const f = make({ local: [{ id: "loc-1", ts: T_LOCAL1, title: "hello local" }] });
    const r = await oas(f, ["session", "search", "--fresh", "--text", "hello", "--format", "json"]);
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string }>;
    expect(rows.map((x) => `${x.host}:${x.id}`).sort()).toEqual(["main2:rem-1", "main2:rem-2", "main4:loc-1"]);
    const call = sshCalls(f)[0];
    expect(call).toContain("search");
    expect(call).toContain("--local-only");
    expect(call.replace(/'/g, "")).toContain("hello");
  });

  test("search --local-only => local only, no ssh", async () => {
    const f = make({ local: [{ id: "loc-1", ts: T_LOCAL1, title: "hello local" }] });
    await expectMultiHostLive();
    const r = await oas(f, ["session", "search", "--text", "hello", "--format", "json", "--local-only"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).length).toBe(1);
    expect(sshCalls(f).length).toBe(0);
  });

  test("search with down host: stderr names host, exit 0 [C5]", async () => {
    const f = make({ local: [{ id: "loc-1", ts: T_LOCAL1, title: "hello local" }] });
    const r = await oas(f, ["session", "search", "--fresh", "--text", "hello", "--format", "json"], { FAKE_SSH_MODE: "down" });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("host main2: unreachable");
    expect(JSON.parse(r.stdout).length).toBe(1);
  });
});

describe("--version and help", () => {
  test("`oas --version` prints `<version> <sha>`, exit 0 [D7]", async () => {
    const f = make();
    const r = await oas(f, ["--version"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toMatch(/^0\.1\.0 ([0-9a-f]{7,40}|unknown)$/);
  });

  test("help lists --host, --local-only and OAS_NO_HOSTS", async () => {
    const f = make();
    const r = await oas(f, ["--help"]);
    expect(r.stdout).toContain("--host");
    expect(r.stdout).toContain("--local-only");
    expect(r.stdout).toContain("OAS_NO_HOSTS");
  });
});
