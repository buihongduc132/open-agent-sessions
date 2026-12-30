import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import * as common from "../../src/stats/extract/common";
import { collectFleetUsage } from "../../src/usage/collect";
import { extractPiUsage } from "../../src/usage/extract";
import { buildUsageReport } from "../../src/usage/rollup";
import type { UsagePayload } from "../../src/usage/types";
import { below, mountTable, sandbox } from "../uses/fixtures";
import { IN, PRICES, WINDOW, amt, claudeRec, ctx, ev, payload, piFile, src, writeJsonl, writeText } from "./fixtures";

let root: string, home: string, nfs: string, done: () => void;
beforeEach(() => {
  ({ root, home, done } = sandbox());
  nfs = join(root, "nfs");
});
afterEach(() => done());

const failed = "on a network disk, not read";
const projects = () => join(home, ".claude", "projects");
function transcript(cwd: string) {
  writeJsonl(join(projects(), "proj", "local.jsonl"), [
    claudeRec({ id: "msg_local", session: "local", input: 12, output: 3, cwd }),
  ]);
}

function linkStore(path: string, target: string) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

// Bun fixes os.homedir() at startup. Keep even the default Pi fallback inside the sandbox.
function local(): UsagePayload {
  writeText(join(root, "oas.config.yaml"), JSON.stringify({ agents: [{ agent: "pi", alias: "pi", enabled: true }] }));
  const script = `
    import { lstatSync, readlinkSync } from "node:fs";
    import { loadUsageRuntime, collectLocalUsage } from ${JSON.stringify(import.meta.resolve("../../src/usage/collect.ts"))};
    const calls = [];
    const io = {
      mounts: () => ${JSON.stringify(mountTable([[nfs, "nfs4"]]))},
      lstat(path) { calls.push(path); return lstatSync(path); },
      readlink(path) { calls.push(path); return readlinkSync(path); },
    };
    const { registry, skipped } = loadUsageRuntime(process.cwd(), process.env.HOME, undefined, io);
    const usage = collectLocalUsage(registry, "main2", ${JSON.stringify(WINDOW)}, {
      skipped, io, stateDir: "./state", quotaPath: "./quota.json",
    });
    process.stdout.write(JSON.stringify({ calls, usage }));
  `;
  const child = Bun.spawnSync([process.execPath, "-e", script], {
    cwd: root, env: { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, ".cache"), OAS_NO_HOSTS: "1" },
  });
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  const { calls, usage }: { calls: string[]; usage: UsagePayload } = JSON.parse(child.stdout.toString());
  expect(below(calls, nfs)).toEqual([]);
  return usage;
}

test("network pi store is not touched and is reported alongside local usage", () => {
  const netPath = join(nfs, "pi");
  linkStore(join(home, ".pi", "agent", "sessions"), netPath);
  transcript(join(root, "local-project"));
  const usage = local();
  expect(usage.events).toHaveLength(1);
  expect(usage.events[0]).toMatchObject({ agent: "claude", sessionId: "local", input: 12, output: 3 });
  expect(usage.sources.filter((s) => s.source === "pi:pi")).toEqual([src("main2", "pi:pi", { failed, netPath })]);
});

test("network cwd ships netCwd", () => {
  const netCwd = join(nfs, "worktrees", "slack-board", "wt1");
  mkdirSync(join(home, ".pi", "agent", "sessions"), { recursive: true });
  transcript(netCwd);
  expect(local().events[0]).toMatchObject({ project: "slack-board", netCwd });
});

test("network claude projects dir is skipped", () => {
  const netPath = join(nfs, "projects");
  mkdirSync(join(home, ".pi", "agent", "sessions"), { recursive: true });
  linkStore(projects(), netPath);
  expect(local().sources.filter((s) => s.source.startsWith("claude:"))).toEqual([
    src("main2", "claude:main", { failed, netPath }),
  ]);
});

async function fleet(...peers: UsagePayload[]) {
  const hosts = peers.map(({ host: name }) => ({ name, ssh: name, oas: "/oas", enabled: true, timeout_s: 1 }));
  const result = await collectFleetUsage({ host_name: "owner", agents: [], hosts }, { adapters: [] }, WINDOW, {
    stateDir: join(root, "state"), quotaPath: join(root, "quota.json"),
    runRemote: async ({ name }) => ({
      exitCode: 0, stderr: "", stdout: JSON.stringify(peers.find((p) => p.host === name)),
    }),
  });
  expect(result.offline).toEqual([]);
  expect(result.payloads.map((p) => p.host)).toEqual(["owner", ...peers.map((p) => p.host)]);
  const report = buildUsageReport({
    ...result, groupBy: ["host"], window: WINDOW, board: null, boardPath: "/board", prices: PRICES, generatedAt: IN,
  });
  return { report, payloads: result.payloads };
}

const skippedPi = (host: string, netPath: string) => payload(host, {
  sources: [src(host, "pi:pi", { failed, netPath })],
});

test("shared store is read once for two peers before report deduplication", async () => {
  const dir = join(root, "shared");
  const file = piFile(join(dir, "slug", "a.jsonl"), "shared-session", [{ id: "turn", input: 17, output: 6 }]);
  const reads = spyOn(common, "readJsonl");
  try {
    // Prove that the spy observes the real reader, then count only fleet reads.
    expect(extractPiUsage([file], ctx("pi")).events).toHaveLength(1);
    expect(reads).toHaveBeenCalledWith(file);
    reads.mockClear();
    const { payloads, report } = await fleet(skippedPi("main2", dir), skippedPi("main3", dir));
    expect({
      reads: reads.mock.calls.filter(([path]) => path === file).length,
      tokens: report.totals.tokens.total,
      failedSources: report.reconcile.failedSources,
      complete: report.reconcile.complete,
    }).toEqual({ reads: 1, tokens: 23, failedSources: [], complete: true });
    expect(payloads[0].events).toHaveLength(1);
    expect(payloads[0].events[0]).toMatchObject({ host: "owner", sessionId: "shared-session", agent: "pi" });
    expect(payloads[0].sources).toHaveLength(1);
    expect(payloads[0].sources[0].source).toMatch(/^pi:shared-pi-\d+$/);
    expect(payloads[0].sources[0].shipped).toEqual(amt(1, 23));
    expect(payloads.slice(1).map((p) => p.sources[0].failed)).toEqual([null, null]);
  } finally {
    reads.mockRestore();
  }
});

test("store the owner cannot read stays failed", async () => {
  const { report } = await fleet(skippedPi("main2", join(root, "missing")));
  expect(report.reconcile).toMatchObject({ failedSources: ["main2/pi:pi"], complete: false });
});

function peerUsage() {
  return payload("main2", {
    events: [ev({ input: 7, output: 4 })],
    sources: [src("main2", "claude:main", { raw: amt(1, 11), shipped: amt(1, 11) })],
    requestSessions: ["claude|s1"],
  });
}

test("owner names a network dir", async () => {
  const repo = join(root, "repo1");
  const netCwd = join(root, "worktrees", "wt1");
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.email=t@t.t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args,
  ], { cwd: root });
  git("init", "-q", repo);
  git("-C", repo, "commit", "-q", "--allow-empty", "-m", "init");
  git("-C", repo, "worktree", "add", "-q", "--detach", netCwd);
  const peer = peerUsage();
  peer.events[0] = { ...peer.events[0], project: "wt1", netCwd };
  const { payloads } = await fleet(peer);
  expect(payloads[1].events[0].project).toBe("repo1");
  expect(payloads[1].events[0]).not.toHaveProperty("netCwd");
});

test("old peer payload merges unchanged", async () => {
  const peer = peerUsage();
  const { payloads, report } = await fleet(peer);
  expect(payloads[1]).toEqual(peer);
  expect(report.totals.tokens.total).toBe(11);
  expect(report.reconcile).toMatchObject({ failedSources: [], complete: true });
});

import fs from "node:fs";
import * as namedFs from "node:fs";
import { runUsage } from "../../src/cli/usage";
import { realIo, withMountIo } from "../../src/shared/mounts";
import * as collection from "../../src/usage/collect";
import { extractCodexUsage } from "../../src/usage/extract";
import { usageRegistry } from "../../src/usage/stores/net";
import { BOARD, IN_S, codexDb, codexRollout } from "./fixtures";

const fakeNfs = () => ({ ...realIo, mounts: () => mountTable([[nfs, "nfs4"]]) });

test("local Codex database uses session totals without probing a network rollout", () => {
  const rollout = codexRollout(join(nfs, "rollout.jsonl"), [
    { ts: IN, input: 30, cached: 0, output: 5, reasoning: 0 },
  ]);
  const db = codexDb(join(root, "state_5.sqlite"), [{ id: "thread", tokens: 777, updated: IN_S, rollout }]);
  const probes = spyOn(namedFs, "existsSync");
  try {
    const result = withMountIo(fakeNfs(), () => extractCodexUsage(db, ctx("codex")));
    expect({
      probed: probes.mock.calls.some(([path]) => path === rollout),
      events: result.events,
      requestSessions: result.requestSessions,
    }).toEqual({
      probed: false,
      events: [expect.objectContaining({ sessionId: "thread", granularity: "session", requestId: null, totalOnly: 777 })],
      requestSessions: [],
    });
  } finally {
    probes.mockRestore();
  }
});

test("local Pi root skips a network slug and reports incomplete usage while keeping local turns", () => {
  const sessions = join(root, "sessions");
  const slug = join(sessions, "remote");
  piFile(join(sessions, "local", "a.jsonl"), "local", [{ id: "a", input: 17, output: 6 }]);
  piFile(join(nfs, "slug", "b.jsonl"), "remote", [{ id: "b", input: 99, output: 8 }]);
  linkStore(slug, join(nfs, "slug"));
  const stats = spyOn(fs, "statSync");
  const reads = spyOn(fs, "readdirSync");
  try {
    const usage = withMountIo(fakeNfs(), () => {
      const registry = usageRegistry({ agents: [{ agent: "pi", alias: "pi", enabled: true, path: sessions }] }, root);
      return collection.collectLocalUsage(registry, "main2", WINDOW, {
        stateDir: join(root, "state"), quotaPath: join(root, "quota.json"),
      });
    });
    const report = buildUsageReport({
      payloads: [usage], offline: [], groupBy: ["host"], window: WINDOW, board: null,
      boardPath: "/board", prices: PRICES, generatedAt: IN,
    });
    const paths = [...stats.mock.calls, ...reads.mock.calls].map(([path]) => String(path));
    expect({
      calls: [...below(paths, slug), ...below(paths, nfs)],
      sessions: usage.events.map((event) => event.sessionId),
      tokens: report.totals.tokens.total,
      failedSources: report.reconcile.failedSources,
      complete: report.reconcile.complete,
    }).toEqual({ calls: [], sessions: ["local"], tokens: 23, failedSources: ["main2/pi:pi"], complete: false });
  } finally {
    reads.mockRestore();
    stats.mockRestore();
  }
});

test("runUsage marks a network board unavailable without probing or reading the snapshot", async () => {
  const boardPath = writeText(join(nfs, "board.json"), JSON.stringify(BOARD));
  // withMountIo restores the previous IO synchronously. Keep runUsage on its synchronous local-only path.
  const runtime = spyOn(collection, "loadUsageRuntime").mockReturnValue({
    config: { agents: [], host_name: "main2" }, registry: { adapters: [] }, skipped: [],
  });
  const localUsage = spyOn(collection, "collectLocalUsage").mockReturnValue(payload("main2"));
  const probes = spyOn(namedFs, "existsSync");
  const reads = spyOn(namedFs, "readFileSync");
  try {
    let out = "";
    const code = await withMountIo(fakeNfs(), () => runUsage(
      { ...WINDOW, format: "json", "local-only": true, "board-snapshot": boardPath },
      { out: (s) => { out += s; }, err: (s) => { throw new Error(s); } },
    ));
    expect(code).toBe(0);
    expect({
      probed: probes.mock.calls.some(([path]) => path === boardPath),
      read: reads.mock.calls.some(([path]) => path === boardPath),
      attribution: JSON.parse(out).attribution,
    }).toMatchObject({ probed: false, read: false, attribution: { boardAvailable: false, boardCapturedAt: null, boardPath } });
  } finally {
    reads.mockRestore();
    probes.mockRestore();
    localUsage.mockRestore();
    runtime.mockRestore();
  }
});
