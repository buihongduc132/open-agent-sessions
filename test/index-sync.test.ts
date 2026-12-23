import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostEntry } from "../src/config/types";
import { hostMsg, pullHost } from "../src/core/hosts";
import { defaultReplicaDir, readReplica, syncHost, syncHosts } from "../src/core/index-sync";
import { hostRow, makeFakeSsh, runCLI, setupMultiHost, type MultiHostEnv } from "./helpers/run-cli";

// oas-index-sync RED T3 (sync engine) + T5 (`oas sync`) [U2] [G1] [G4].

const MAIN2: HostEntry = { name: "main2", ssh: "bhd-main2", oas: "/home/fake/.oas/bin/oas", enabled: true, timeout_s: 120 };
const BOX3: HostEntry = { name: "box3", ssh: "bhd-box3", oas: "/home/fake/.oas/bin/oas", enabled: true, timeout_s: 120 };
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;

let work: string;
let sshBin: string;
let dir: string;
let log: string;
let stdoutFile: string;
const SAVED: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "FAKE_SSH_LOG", "FAKE_SSH_MODE", "FAKE_SSH_MODE_bhd_main2", "FAKE_SSH_MODE_bhd_box3",
  "FAKE_SSH_STDOUT_FILE", "FAKE_SSH_STDOUT_FILE_bhd_main2", "FAKE_SSH_STDOUT_FILE_bhd_box3", "XDG_CACHE_HOME", "FAKE_SSH_RELEASE",
];

const withSnippets = () => [
  hostRow("r1", "2026-03-01T00:00:00Z", { snippet: "first words" }),
  hostRow("r2", "2026-03-02T00:00:00Z", { snippet: "" }),
];

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "oas-idx-sync-"));
  sshBin = join(makeFakeSsh(join(work, "bin")), "ssh");
  dir = join(work, "index");
  log = join(work, "ssh.log");
  stdoutFile = join(work, "out.json");
  writeFileSync(stdoutFile, JSON.stringify(withSnippets()));
  for (const k of ENV_KEYS) SAVED[k] = process.env[k];
  process.env.FAKE_SSH_LOG = log;
  process.env.FAKE_SSH_MODE = "ok";
  process.env.FAKE_SSH_STDOUT_FILE = stdoutFile;
  delete process.env.FAKE_SSH_MODE_bhd_main2;
  delete process.env.FAKE_SSH_MODE_bhd_box3;
  delete process.env.FAKE_SSH_STDOUT_FILE_bhd_main2;
  delete process.env.FAKE_SSH_STDOUT_FILE_bhd_box3;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  try {
    chmodSync(dir, 0o755);
  } catch {
    // dir may not exist
  }
  rmSync(work, { recursive: true, force: true });
});

const opts = () => ({ cacheDir: dir, sshBin });
const replicaFile = () => join(dir, "main2.json");

describe("readReplica (T3) [G1]", () => {
  test("null when absent or invalid; rows + ts when valid; host name sanitized like the cache", () => {
    expect(readReplica("main2", dir)).toBeNull();
    mkdirSync(dir, { recursive: true });
    writeFileSync(replicaFile(), "{not json");
    expect(readReplica("main2", dir)).toBeNull();
    writeFileSync(replicaFile(), JSON.stringify({ rows: [] }));
    expect(readReplica("main2", dir)).toBeNull();
    writeFileSync(replicaFile(), JSON.stringify({ ts: "2026-03-01T00:00:00.000Z", rows: [hostRow("x", "2026-03-01T00:00:00Z")] }));
    const got = readReplica("main2", dir)!;
    expect(got.ts).toBe("2026-03-01T00:00:00.000Z");
    expect(got.rows.map((r) => r.id)).toEqual(["x"]);
    writeFileSync(join(dir, "we_ird_name.json"), JSON.stringify({ ts: "t", rows: [] }));
    expect(readReplica("we/ird name", dir)).toEqual({ ts: "t", rows: [] });
  });

  test("defaultReplicaDir honours XDG_CACHE_HOME and syncHost writes there when cacheDir is not given", async () => {
    process.env.XDG_CACHE_HOME = join(work, "xdg");
    expect(defaultReplicaDir()).toBe(join(work, "xdg", "oas", "index"));
    const r = await syncHost(MAIN2, { sshBin });
    expect(r.ok).toBe(true);
    expect(existsSync(join(work, "xdg", "oas", "index", "main2.json"))).toBe(true);
    expect(readReplica("main2", defaultReplicaDir())!.rows.length).toBe(2);
  });
});

describe("syncHost (T3) [U2] [G1] [G4]", () => {
  test("writes <dir>/main2.json mode 0600 (dir 0700) with ts + rows incl snippet; line main2: synced 2 rows in <n>s", async () => {
    const before = Date.now();
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(true);
    expect(r.host).toBe("main2");
    expect(r.rows).toBe(2);
    expect(r.line).toMatch(/^main2: synced 2 rows in \d+(\.\d)?s$/);
    expect(statSync(replicaFile()).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const file = JSON.parse(readFileSync(replicaFile(), "utf8")) as { ts: string; rows: Array<Record<string, unknown>> };
    expect(Date.parse(file.ts)).toBeGreaterThanOrEqual(before);
    expect(file.rows.map((x) => x.id)).toEqual(["r1", "r2"]);
    expect(file.rows[0].snippet).toBe("first words");
    expect(file.rows.every((x) => x.host === "main2")).toBe(true);
    expect(readReplica("main2", dir)!.rows.length).toBe(2);
  });

  test("ssh args carry --local-only --with-snippet --limit 0 and BatchMode [U1]", async () => {
    await syncHost(MAIN2, opts());
    const call = readFileSync(log, "utf8");
    expect(call).toContain("bhd-main2");
    expect(call).toContain("--local-only");
    expect(call).toContain("--with-snippet");
    expect(call).toContain("BatchMode=yes");
    expect(call.replace(/'/g, "")).toMatch(/--limit\s+0/);
    expect(call.replace(/'/g, "")).toMatch(/session\s+list/);
  });

  test('unreachable keeps the old file and gives "host main2: unreachable, replica from <ts> kept" [C6]', async () => {
    await syncHost(MAIN2, opts());
    const before = readFileSync(replicaFile(), "utf8");
    const oldTs = (JSON.parse(before) as { ts: string }).ts;
    process.env.FAKE_SSH_MODE = "down";
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(false);
    expect(r.line).toBe(hostMsg.syncFailed("main2", oldTs));
    expect(r.line).toBe(`host main2: unreachable, replica from ${oldTs} kept`);
    expect(readFileSync(replicaFile(), "utf8")).toBe(before);
  });

  test('unreachable with no prior file: ok false, "host main2: unreachable, no replica yet", no file created [C20]', async () => {
    process.env.FAKE_SSH_MODE = "down";
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(false);
    expect(r.line).toBe("host main2: unreachable, no replica yet");
    expect(existsSync(replicaFile())).toBe(false);
  });

  test("replica cannot be written (cache dir is a file): ok false, \"replica not written, sync failed\", never \"synced\" [C21] [D15]", async () => {
    writeFileSync(dir, "i am a file, not a dir");
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(false);
    expect(r.line).toBe("host main2: replica not written, sync failed");
    expect(r.line).not.toContain("synced");
  });

  test.skipIf(IS_ROOT)("read-only replica dir with an OLD replica: not written, ts older than sync start is not trusted [C21]", async () => {
    await syncHost(MAIN2, opts());
    const oldTs = (JSON.parse(readFileSync(replicaFile(), "utf8")) as { ts: string }).ts;
    await Bun.sleep(30);
    chmodSync(dir, 0o555);
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(false);
    expect(r.line).toBe("host main2: replica not written, sync failed");
    expect(r.line).not.toContain("synced");
    expect((JSON.parse(readFileSync(replicaFile(), "utf8")) as { ts: string }).ts).toBe(oldTs);
  });

  test('remote that ignores --with-snippet (rows without snippet key): rows stored, line ends with the update-oas warning [C5] [G4]', async () => {
    writeFileSync(stdoutFile, JSON.stringify([hostRow("r1", "2026-03-01T00:00:00Z"), hostRow("r2", "2026-03-02T00:00:00Z")]));
    const r = await syncHost(MAIN2, opts());
    expect(r.ok).toBe(true);
    expect(r.rows).toBe(2);
    expect(r.line.startsWith("main2: synced 2 rows in ")).toBe(true);
    expect(r.line.endsWith("host main2: update oas there for text search; synced titles only")).toBe(true);
    expect(r.line.split("\n").length).toBe(2);
    expect(readReplica("main2", dir)!.rows.length).toBe(2);
  });

  test('rows with a snippet key (even "") give no warning; an empty remote list gives no warning either', async () => {
    const r = await syncHost(MAIN2, opts());
    expect(r.line).not.toContain("update oas");
    writeFileSync(stdoutFile, "[]");
    const empty = await syncHost(MAIN2, opts());
    expect(empty.ok).toBe(true);
    expect(empty.line).toMatch(/^main2: synced 0 rows in /);
    expect(empty.line).not.toContain("update oas");
  });

  test("concurrent reader loop never sees invalid JSON while syncHost rewrites [G1] [C3]", async () => {
    await syncHost(MAIN2, opts());
    let stop = false;
    let reads = 0;
    let bad = 0;
    const reader = (async () => {
      while (!stop) {
        try {
          JSON.parse(readFileSync(replicaFile(), "utf8"));
          reads++;
        } catch {
          bad++;
        }
        await Bun.sleep(1);
      }
    })();
    for (let i = 0; i < 12; i++) await syncHost(MAIN2, opts());
    stop = true;
    await reader;
    expect(reads).toBeGreaterThan(0);
    expect(bad).toBe(0);
  });

  const FAILURES: Array<[string, () => void, { timeout_s?: number }]> = [
    ["remote exit 127", () => { process.env.FAKE_SSH_MODE = "exit127"; }, {}],
    ["non-JSON stdout", () => { process.env.FAKE_SSH_MODE = "garbage"; }, {}],
    ["timeout 124", () => { process.env.FAKE_SSH_MODE = "hang"; }, { timeout_s: 1 }],
  ];
  for (const [label, arm, hostOver] of FAILURES) {
    test(`${label} gives the same "unreachable" line as ssh 255, with and without a prior replica, ok false [C25]`, async () => {
      const host = { ...MAIN2, ...hostOver };
      arm();
      const none = await syncHost(host, opts());
      expect(none.ok).toBe(false);
      expect(none.line).toBe("host main2: unreachable, no replica yet");
      process.env.FAKE_SSH_MODE = "ok";
      await syncHost(MAIN2, opts());
      const oldTs = (JSON.parse(readFileSync(replicaFile(), "utf8")) as { ts: string }).ts;
      arm();
      const kept = await syncHost(host, opts());
      expect(kept.ok).toBe(false);
      expect(kept.line).toBe(`host main2: unreachable, replica from ${oldTs} kept`);
    }, 20000);
  }
});

describe("syncHosts (T3)", () => {
  test("result order = input order; one failing host does not stop the other", async () => {
    process.env.FAKE_SSH_MODE_bhd_main2 = "down";
    const res = await syncHosts([MAIN2, BOX3], opts());
    expect(res.map((r) => r.host)).toEqual(["main2", "box3"]);
    expect(res.map((r) => r.ok)).toEqual([false, true]);
    expect(res[0].line).toBe("host main2: unreachable, no replica yet");
    expect(res[1].line).toMatch(/^box3: synced 2 rows in /);
    expect(existsSync(join(dir, "box3.json"))).toBe(true);
    expect(existsSync(join(dir, "main2.json"))).toBe(false);
  });

  test("empty host list gives an empty result", async () => {
    expect(await syncHosts([], opts())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T5 bin level: `oas sync [--host NAME]`
// ---------------------------------------------------------------------------
describe("oas sync (bin) [U2] [D2] [D3] [D15]", () => {
  let fx: MultiHostEnv | undefined;
  afterEach(() => {
    if (fx) rmSync(fx.work, { recursive: true, force: true });
    fx = undefined;
  });
  const TWO_HOSTS =
    "host_name: main4\nhosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/fake/.oas/bin/oas\n  - name: box3\n    ssh: bhd-box3\n    oas: /home/fake/.oas/bin/oas\n";

  function make(extra?: Parameters<typeof setupMultiHost>[0]): MultiHostEnv {
    fx = setupMultiHost(extra ?? { local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }] });
    fx.setRemote(withSnippets());
    return fx;
  }
  const oas = (f: MultiHostEnv, args: string[], extra: Record<string, string> = {}) =>
    runCLI(args, 20000, { cwd: f.work, env: { ...f.env, ...extra } });
  const rep = (f: MultiHostEnv, name = "main2") => join(f.env.XDG_CACHE_HOME, "oas", "index", `${name}.json`);
  function sshCalls(f: MultiHostEnv): string[] {
    if (!existsSync(f.sshLog)) return [];
    return readFileSync(f.sshLog, "utf8").split("--END--\n").filter((c) => c.trim());
  }

  test("prints one line per host, writes <cache>/oas/index/main2.json mode 600, exit 0; never lists local rows [D2]", async () => {
    const f = make();
    const r = await oas(f, ["sync"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/^main2: synced 2 rows in \d+(\.\d)?s\n$/);
    expect(statSync(rep(f)).mode & 0o777).toBe(0o600);
    expect(r.stdout).not.toContain("loc-1");
    expect(sshCalls(f).length).toBe(1);
  });

  test("two hosts give two lines in config order; --host main2 syncs only main2", async () => {
    const f = make({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }], hostsYaml: TWO_HOSTS });
    const all = await oas(f, ["sync"]);
    expect(all.exitCode).toBe(0);
    const lines = all.stdout.trim().split("\n");
    expect(lines.length).toBe(2);
    expect(lines[0]).toMatch(/^main2: synced/);
    expect(lines[1]).toMatch(/^box3: synced/);
    rmSync(f.sshLog, { force: true });
    const one = await oas(f, ["sync", "--host", "main2"]);
    expect(one.exitCode).toBe(0);
    expect(one.stdout.trim().split("\n").length).toBe(1);
    const calls = sshCalls(f);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("bhd-main2");
    expect(calls[0]).not.toContain("bhd-box3");
  });

  test("unknown host exits 1 with hostMsg.unknownHost, no ssh", async () => {
    const f = make();
    const r = await oas(f, ["sync", "--host", "nope"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(hostMsg.unknownHost("nope", ["main2"]));
    expect(sshCalls(f).length).toBe(0);
  });

  test('no hosts configured prints "no hosts configured", exit 0, no ssh; `--host local` does the same', async () => {
    const f = make({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }], withHosts: false });
    const r = await oas(f, ["sync"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("no hosts configured\n");
    expect(sshCalls(f).length).toBe(0);
    const g = make();
    const loc = await oas(g, ["sync", "--host", "local"]);
    expect(loc.exitCode).toBe(0);
    expect(loc.stdout).toBe("no hosts configured\n");
  });

  test("exit 1 when any host failed (old replica kept / no replica / not written), 0 when all ok [D15]", async () => {
    const f = make({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }], hostsYaml: TWO_HOSTS });
    // main2 down, box3 ok -> exit 1, both lines still printed
    const mixed = await oas(f, ["sync"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(mixed.exitCode).toBe(1);
    expect(mixed.stdout).toContain("host main2: unreachable, no replica yet");
    expect(mixed.stdout).toMatch(/^box3: synced 2 rows in /m);
    // old replica kept variant
    const ok = await oas(f, ["sync", "--host", "main2"]);
    expect(ok.exitCode).toBe(0);
    const oldTs = (JSON.parse(readFileSync(rep(f), "utf8")) as { ts: string }).ts;
    const kept = await oas(f, ["sync", "--host", "main2"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(kept.exitCode).toBe(1);
    expect(kept.stdout).toBe(`host main2: unreachable, replica from ${oldTs} kept\n`);
    // not written variant: cache dir path is a file
    const g = make();
    writeFileSync(join(g.env.XDG_CACHE_HOME), "x");
    const nw = await oas(g, ["sync"]);
    expect(nw.exitCode).toBe(1);
    expect(nw.stdout).toBe("host main2: replica not written, sync failed\n");
  });

  test('unreachable with no replica prints "host main2: unreachable, no replica yet" and exits 1', async () => {
    const f = make();
    const r = await oas(f, ["sync"], { FAKE_SSH_MODE: "down" });
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("host main2: unreachable, no replica yet\n");
    expect(existsSync(rep(f))).toBe(false);
  });

  test("after sync, list works with main2 ssh down: main2 rows from the replica, 1 ssh call total (the sync) [D3]", async () => {
    const f = make();
    const s = await oas(f, ["sync"]);
    expect(s.exitCode).toBe(0);
    const t0 = Date.now();
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE: "down" });
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string; snippet?: string }>;
    expect(rows.filter((x) => x.host === "main2").map((x) => x.id).sort()).toEqual(["r1", "r2"]);
    expect(rows.find((x) => x.id === "r1")!.snippet).toBe("first words");
    expect(sshCalls(f).length).toBe(1);
    expect(Date.now() - t0).toBeLessThan(15000);
  });

  test("help lists `oas sync`, --fresh and --with-snippet", async () => {
    const f = make();
    const r = await oas(f, ["--help"]);
    expect(r.stdout).toContain("oas sync");
    expect(r.stdout).toContain("--fresh");
    expect(r.stdout).toContain("--with-snippet");
  });
});

// ---------------------------------------------------------------------------
// issue #72: per-host lock + timeout backoff (flow/plans/2026-12-23-oas72-sync-lock-backoff.md) [U2] [U3]
// ---------------------------------------------------------------------------
const SKIPPED = "host main2: sync already running, skipped";
const MIN = 60_000;
const lockFile = (name = "main2") => join(dir, `${name}.lock.db`);
const stateFile = (name = "main2") => join(dir, `${name}.sync-state.json`);

function sshCount(path = log): number {
  return existsSync(path) ? readFileSync(path, "utf8").split("--END--\n").length - 1 : 0;
}

async function waitFor(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error("waitFor: condition not met");
    await Bun.sleep(10);
  }
}

/** Takes the lock the way the plan defines it; returns the release function. Throws when already held. */
function holdLock(name = "main2"): () => void {
  mkdirSync(dir, { recursive: true });
  const db = new Database(lockFile(name));
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    db.close();
    throw err;
  }
  return () => {
    db.exec("ROLLBACK");
    db.close();
  };
}

/** Fake clock, far from real time so a backoff that ignores opts.now is caught. */
const T0 = Date.parse("2026-01-01T00:00:00Z");
let clock = T0;
const clocked = () => ({ ...opts(), now: () => clock });
function syncAs(mode: string, host: HostEntry = MAIN2) {
  process.env.FAKE_SSH_MODE = mode;
  return syncHost(host, clocked());
}
const backedOff = (n: number, minutes: number, name = "main2", host = "main2") =>
  `host ${host}: backed off after ${n} timeouts, next try in ${minutes}m (reset: delete ${stateFile(name)})`;

/** The next call must be refused without ssh. */
async function expectBackedOff(n: number, minutes: number): Promise<void> {
  const before = sshCount();
  const r = await syncAs("ok");
  expect(sshCount()).toBe(before);
  expect(r.ok).toBe(false);
  expect(r.line).toBe(backedOff(n, minutes));
}

/** `times` syncs that must each reach ssh. */
async function expectSsh(mode: string, times: number): Promise<void> {
  for (let i = 0; i < times; i++) {
    const before = sshCount();
    await syncAs(mode);
    expect(sshCount()).toBe(before + 1);
  }
}

describe("sync lock (#72) [U2] [U3]", () => {
  test("two concurrent syncHost, no replica dir yet: one ssh call, the other is skipped while the first still runs", async () => {
    expect(existsSync(dir)).toBe(false);
    process.env.FAKE_SSH_MODE = "gate";
    process.env.FAKE_SSH_RELEASE = join(work, "release");
    const both = [syncHost(MAIN2, opts()), syncHost(MAIN2, opts())];
    let first: Awaited<ReturnType<typeof syncHost>> | undefined;
    void Promise.race(both).then((r) => (first = r));
    let early: typeof first;
    try {
      await waitFor(() => first !== undefined || sshCount() >= 2);
      early = first;
    } finally {
      writeFileSync(join(work, "release"), "");
    }
    const results = await Promise.all(both);
    expect(sshCount()).toBe(1);
    expect(early?.line).toBe(SKIPPED);
    expect(early?.ok).toBe(false);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  }, 30000);

  test("two `oas sync` processes: second exits 1 with the skip line and no ssh; after SIGKILL of the holder the next sync runs", async () => {
    const f = setupMultiHost({ local: [] });
    const release = join(f.work, "release");
    f.setRemote(withSnippets());
    const holder = Bun.spawn(["bun", join(process.cwd(), "bin", "oas"), "sync"], {
      cwd: f.work,
      env: { ...process.env, ...f.env, FAKE_SSH_MODE: "gate", FAKE_SSH_RELEASE: release },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      await waitFor(() => sshCount(f.sshLog) === 1);
      const second = await runCLI(["sync"], 20000, { cwd: f.work, env: f.env });
      expect(second.stdout).toBe(`${SKIPPED}\n`);
      expect(second.exitCode).toBe(1);
      expect(sshCount(f.sshLog)).toBe(1);

      holder.kill(9);
      await holder.exited;
      const third = await runCLI(["sync"], 20000, { cwd: f.work, env: f.env });
      expect(third.stdout).toMatch(/^main2: synced 2 rows in /);
      expect(third.exitCode).toBe(0);
    } finally {
      holder.kill(9);
      writeFileSync(release, "");
      await holder.exited;
      rmSync(f.work, { recursive: true, force: true });
    }
  }, 60000);

  test("lock is released after success, after failure and after a throw", async () => {
    const throwing = { ...MAIN2 };
    Object.defineProperty(throwing, "oas", {
      get() {
        throw new Error("boom");
      },
    });
    const cases: Array<[string, HostEntry, boolean]> = [["ok", MAIN2, true], ["down", MAIN2, false], ["ok", throwing, false]];
    for (const [mode, host, ok] of cases) {
      process.env.FAKE_SSH_MODE = mode;
      const r = await syncHost(host, opts());
      expect(r.ok).toBe(ok);
      expect(existsSync(lockFile())).toBe(true);
      holdLock()(); // throws SQLITE_BUSY if syncHost still holds it
    }
    process.env.FAKE_SSH_MODE = "ok";
    expect((await syncHost(MAIN2, opts())).ok).toBe(true);
  });

  const UNUSABLE: Array<[string, () => void]> = [
    ["is a directory", () => mkdirSync(lockFile(), { recursive: true })],
    ["is not a database", () => { mkdirSync(dir, { recursive: true }); writeFileSync(lockFile(), "garbage ".repeat(64)); }],
  ];
  for (const [label, arm] of UNUSABLE) {
    test(`lock file ${label}: sync runs unguarded, not reported as running`, async () => {
      arm();
      const r = await syncHost(MAIN2, opts());
      expect(r.ok).toBe(true);
      expect(sshCount()).toBe(1);
    });
  }

  test("a lock skip makes no ssh and neither raises nor resets the timeout count", async () => {
    clock = T0;
    await expectSsh("exit124", 2);
    const release = holdLock();
    try {
      const before = existsSync(stateFile()) ? readFileSync(stateFile(), "utf8") : null;
      const r = await syncAs("ok");
      expect(r.ok).toBe(false);
      expect(r.line).toBe(SKIPPED);
      expect(sshCount()).toBe(2);
      expect(before).not.toBeNull();
      expect(readFileSync(stateFile(), "utf8")).toBe(before!);
    } finally {
      release();
    }
    await expectSsh("exit124", 1);
    await expectBackedOff(3, 10);
  });

  test("host name is sanitised in the lock and state file names", async () => {
    clock = T0;
    const odd = { ...MAIN2, name: "we/ird name" };
    const release = holdLock("we_ird_name");
    try {
      const r = await syncAs("ok", odd);
      expect(r.line).toBe("host we/ird name: sync already running, skipped");
      expect(sshCount()).toBe(0);
    } finally {
      release();
    }
    for (let i = 0; i < 3; i++) await syncAs("exit124", odd);
    expect(existsSync(stateFile("we_ird_name"))).toBe(true);
    expect((await syncAs("ok", odd)).line).toBe(backedOff(3, 10, "we_ird_name", "we/ird name"));
    expect(sshCount()).toBe(3);
  });
});

describe("sync backoff (#72) [U2]", () => {
  beforeEach(() => {
    clock = T0;
    process.env.FAKE_SSH_RELEASE = join(work, "never-released");
  });

  test("3 consecutive timeouts (local timer, remote 124, remote 137): no ssh, exact line; deleting the state file resets", async () => {
    await syncAs("gate", { ...MAIN2, timeout_s: 0.2 });
    await expectSsh("exit124", 1);
    await expectSsh("exit137", 1);
    await expectBackedOff(3, 10);
    clock = T0 + 4 * MIN;
    await expectBackedOff(3, 6);
    rmSync(stateFile());
    await expectSsh("ok", 1);
  });

  test("delay doubles 10, 20, 40 then caps at 60 minutes", async () => {
    await expectSsh("exit124", 3);
    let n = 3;
    for (const delay of [10, 20, 40, 60, 60]) {
      const failedAt = clock;
      clock = failedAt + (delay - 1) * MIN;
      await expectBackedOff(n, 1);
      clock = failedAt + delay * MIN + 1;
      await expectSsh("exit124", 1);
      n++;
    }
  });

  for (const outcome of ["ok", "down", "exit127", "garbage"]) {
    test(`a non-timeout outcome (${outcome}) resets the count`, async () => {
      await expectSsh("exit124", 2);
      await expectSsh(outcome, 1);
      await expectSsh("exit124", 3); // still reaches ssh: count restarted at 0
      await expectBackedOff(3, 10);
    });
  }

  test("5 ssh-255 failures never back off; 3 timeouts after them do", async () => {
    await expectSsh("down", 5);
    await expectSsh("exit124", 3);
    await expectBackedOff(3, 10);
  });

  test("corrupt state file counts as no failures", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(stateFile(), "{not json");
    await expectSsh("exit124", 3);
    await expectBackedOff(3, 10);
  });

  test("backoff is per host: box3 still syncs while main2 is backed off", async () => {
    await expectSsh("exit124", 3);
    process.env.FAKE_SSH_MODE = "ok";
    const res = await syncHosts([MAIN2, BOX3], clocked());
    expect(res.map((r) => r.ok)).toEqual([false, true]);
    expect(res[0].line).toBe(backedOff(3, 10));
    expect(sshCount()).toBe(4);
  });
});

describe("pullHost timedOut (#72) [U2]", () => {
  const pull = async (mode: string, timeout_s = 120) => {
    process.env.FAKE_SSH_MODE = mode;
    process.env.FAKE_SSH_RELEASE = join(work, "never-released");
    return (await pullHost({ ...MAIN2, timeout_s }, ["session", "list"], [], opts())) as { ok: boolean; timedOut?: boolean };
  };

  for (const [label, mode, timeout_s] of [["local timer", "gate", 0.2], ["remote exit 124", "exit124", 120], ["remote exit 137", "exit137", 120]] as const) {
    test(`${label} sets timedOut: true`, async () => {
      const r = await pull(mode, timeout_s);
      expect(r.ok).toBe(false);
      expect(r.timedOut).toBe(true);
    });
  }

  test("ok, ssh 255, exit 127 and non-JSON are not timeouts", async () => {
    for (const mode of ["ok", "down", "exit127", "garbage"]) expect((await pull(mode)).timedOut).toBeFalsy();
  });
});
