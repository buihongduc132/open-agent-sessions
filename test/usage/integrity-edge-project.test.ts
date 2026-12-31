// OAS-6. Unchanged Grok transcripts must reflect current Git and saved checkout evidence.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createGrokAdapter } from "../../src/adapters/grok";
import { clearProjectMemo, projectOf } from "../../src/stats/project";
import { clearProjectMemory, loadProjectMemory } from "../../src/stats/project/memory";
import { statsRowsToUsage } from "../../src/usage/extract";
import { buildUsageReport } from "../../src/usage/rollup";
import { IN, PRICES, WINDOW, ctx, payload, tmp, writeJsonl, writeText } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => {
  clearProjectMemo();
  clearProjectMemory();
  done();
});

function session(id: string, cwd: string, tokens = 1) {
  const dir = join(root, "sessions", encodeURIComponent(cwd), id);
  writeText(join(dir, "summary.json"), JSON.stringify({ info: { id, cwd }, created_at: IN, updated_at: IN }));
  writeJsonl(join(dir, "chat_history.jsonl"), [
    { type: "assistant", model_id: "gpt-test", usage: { input_tokens: tokens, output_tokens: 0 } },
  ]);
}

function read(cache = "cache") {
  clearProjectMemo();
  const adapter = createGrokAdapter({ agent: "grok", alias: "main", enabled: true },
    { sessionsDir: join(root, "sessions"), statsCacheDir: join(root, cache) });
  const result = statsRowsToUsage(adapter.getSessionStats!(), ctx("grok"));
  expect(result.source.failed).toBeNull();
  return result;
}

function git(cwd: string, ...args: string[]) {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
  });
  expect(p.exitCode).toBe(0);
}

function repo(dir: string, origin: string) {
  const cwd = join(root, dir, "api");
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "-q");
  git(cwd, "remote", "add", "origin", origin);
  return cwd;
}

const origin = "https://example.invalid/org/api.git";
const saved = "a".repeat(32);

test("Grok warm cache learns saved identity for a deleted checkout", () => {
  const cwd = join(root, "worktrees", "DYS-26");
  session("s", cwd);
  expect(read().events[0].project).toBeNull();
  loadProjectMemory(writeText(join(root, "memory.json"), JSON.stringify({ [cwd]: ["api", saved] })));
  expect(read("cold").events[0]).toMatchObject({ project: "api", projectId: saved });
  expect(read().events[0]).toMatchObject({ project: "api", projectId: saved });
});

test("Grok warm cache follows an origin change without a transcript edit", () => {
  const cwd = repo("first", origin);
  session("s", cwd);
  const before = read().events[0].projectId;
  expect(before).toBeTruthy();
  git(cwd, "remote", "set-url", "origin", "https://example.invalid/other/api.git");
  const after = read("cold").events[0].projectId;
  expect(after).toBeTruthy();
  expect(after).not.toBe(before);
  expect(read().events[0].projectId).toBe(after);
});

for (const name of ["api", "other"]) {
  test("legacy subdirectory uses only matching worktree identity for " + name, () => {
    const checkout = join(root, "worktrees", "DYS-26");
    const cwd = join(checkout, "src");
    loadProjectMemory(writeText(join(root, "memory.json"), JSON.stringify({ [cwd]: name, [checkout]: ["api", saved] })));
    session("s", cwd);
    const event = read().events[0];
    expect(event.project).toBe(name);
    expect(event.projectId).toBe(name === "api" ? saved : undefined);
  });
}

for (const protocol of ["https", "http", "git", "ssh"]) {
  test(protocol + " origin distinguishes port 22 only for non-SSH transports", () => {
    const a = repo("default", protocol + "://example.invalid/org/api.git");
    const b = repo("port", protocol + "://example.invalid:22/org/api.git");
    session("default", a);
    session("port", b);
    const ids = read().events.map(e => e.projectId);
    expect(ids).toHaveLength(2);
    expect(ids.every(Boolean)).toBeTrue();
    expect(ids).toContain(projectOf(a).projectId);
    expect(new Set(ids).size).toBe(protocol === "ssh" ? 1 : 2);
  });
}

for (const collision of [true, false]) {
  test("Grok name-only usage with " + (collision ? "ambiguous" : "unique") + " Git evidence", () => {
    session("first", repo("first", origin), 1);
    if (collision) session("second", repo("second", "https://example.invalid/other/api.git"), 2);
    session("legacy", join(root, "missing", "api"), 4);
    const { source, events, requestSessions } = read();
    const r = buildUsageReport({ payloads: [payload(source.host, { sources: [source], events, requestSessions })],
      groupBy: ["project"], offline: [], window: WINDOW, board: null, boardPath: "", prices: PRICES, generatedAt: WINDOW.until });
    expect(r.reconcile.complete).toBeTrue();
    expect(r.groups.map(g => g.tokens.total)).toEqual(collision ? [4, 2, 1] : [5]);
    expect(r.groups[0].key.project).toBe(collision ? "unattributed" : "api");
    expect(r.unattributed.project).toBe(collision ? 4 : 0);
  });
}
