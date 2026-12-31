// OAS-6 G4, G6, G7. Git operations use only disposable local fixture repositories.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { projectOf, resolveProject } from "../../src/stats/project";
import { rememberProject } from "../../src/stats/project/memory";
import { extractClaudeUsage } from "../../src/usage/extract";
import { buildUsageReport } from "../../src/usage/rollup";
import { adoptSharedStores } from "../../src/usage/stores";
import { PRICES, SECRET, WINDOW, claudeRec, ctx, ev, payload, tmp, touch, writeJsonl } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

function git(dir: string, ...args: string[]) {
  const p = Bun.spawnSync(["git", "-C", dir, ...args], {
    env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
  });
  expect(p.exitCode).toBe(0);
}

function repo(path: string, origin?: string) {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  if (origin) git(dir, "remote", "add", "origin", origin);
  return dir;
}

function projects(...dirs: (string | null)[]) {
  const files = dirs.map((cwd, i) => touch(writeJsonl(join(root, i + ".jsonl"), [{
    ...claudeRec({ id: "msg" + i, session: "s" + i, input: 2 ** i, output: 0 }), cwd,
  }])));
  const { events, requestSessions, source } = extractClaudeUsage(files, ctx("claude"));
  expect(events.length).toBe(dirs.length);
  const r = buildUsageReport({ payloads: [payload("main2", { events, requestSessions, sources: [source] })],
    groupBy: ["project"], offline: [], window: WINDOW, board: null, boardPath: "", prices: PRICES, generatedAt: WINDOW.until });
  expect(r.reconcile.complete).toBeTrue();
  const keys = r.groups.map(g => g.key.project!);
  expect(keys.every(k => Boolean(k?.trim()))).toBeTrue();
  expect(new Set(keys).size).toBe(keys.length);
  const json = JSON.stringify({ events, r });
  for (const marker of [root, SECRET, "example.invalid"]) expect(json.includes(marker)).toBeFalse();
  return r;
}

test("unrelated local Git roots named api remain separate", () => {
  const a = repo("first/api"), b = repo("second/api");
  expect(projects(a, b).groups.map(g => g.tokens.total)).toEqual([2, 1]);
});

test("opaque identity coalesces equivalent origins and linked checkouts, separates another owner", () => {
  const a = repo("a/api", "https://" + SECRET + "@example.invalid/org/api.git");
  const b = repo("b/api", "git@example.invalid:org/api.git");
  const c = repo("c/api", "https://example.invalid/other/api.git");
  const wt = join(root, "worktrees/DYS-26");
  git(a, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "base");
  git(a, "worktree", "add", "--detach", "-q", wt);
  expect(projects(a, b, c, wt).groups.map(g => g.tokens.total)).toEqual([11, 4]);
  const ids = [a, b, c, wt].map(path => Reflect.get(projectOf(path), "projectId"));
  expect(ids.every(id => typeof id === "string" && id.trim())).toBeTrue();
  expect(ids[0]).toBe(ids[1]);
  expect(ids[0]).toBe(ids[3]);
  expect(ids[0]).not.toBe(ids[2]);
  for (const marker of [root, SECRET, "example.invalid", "org/api"]) expect(JSON.stringify(ids).includes(marker)).toBeFalse();
});

test("owner resolution carries Git identity through peer adoption", () => {
  const path = repo("owner/api");
  const peer = payload("peer", { events: [ev({ host: "peer", netCwd: path })] });
  adoptSharedStores([payload("owner"), peer], () => { throw Error("unexpected store read"); });
  expect(peer.events[0].netCwd).toBeUndefined();
  expect(peer.events[0].project).toBe("api");
  const id = Reflect.get(peer.events[0], "projectId");
  expect(id).toBeTruthy();
  expect(id).toBe(Reflect.get(projectOf(path), "projectId"));
});

test("only the missing project uses the unattributed sentinel", () => {
  const r = projects(repo("unattributed"), null);
  expect(r.unattributed.project).toBe(2);
  expect(r.groups.find(g => g.key.project === "unattributed")?.tokens.total).toBe(2);
  expect(r.groups.find(g => g.key.project !== "unattributed")?.tokens.total).toBe(1);
});

test("deleted ticket checkouts use memory or suffix evidence without generating ticket rows", () => {
  const paths = ["DYS-26", "wt-DYS-26", "DYS-26-paperclip-configuration"].map(n => join(root, "worktrees", n));
  rememberProject(paths[0], "paperclip-configuration");
  const r = projects(...paths);
  expect(r.groups.every(g => ["paperclip-configuration", "unattributed"].includes(g.key.project!))).toBeTrue();
  expect([5, 7]).toContain(r.groups.find(g => g.key.project === "paperclip-configuration")?.tokens.total);
});

for (const name of ["DYS-26", "wt-DYS-26"]) {
  test("no evidence for missing " + name + " means no project", () => {
    expect(resolveProject(join(root, "worktrees", name))).toBeNull();
  });
  test("live Git keeps " + name, () => {
    expect(resolveProject(repo("worktrees/" + name))).toBe(name);
  });
}

test("deleted worktree suffix recovers the project name", () => {
  expect(resolveProject(join(root, "worktrees/DYS-26-paperclip-configuration"))).toBe("paperclip-configuration");
});
