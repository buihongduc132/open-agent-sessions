// OAS-6 independent review. G3 counts real responses, G5 bounds suppression, G7 requires checkout evidence.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Config } from "../../src/config/types";
import { resolveProject } from "../../src/stats/project";
import { rememberProject } from "../../src/stats/project/memory";
import { collectFleetUsage } from "../../src/usage/collect";
import { extractClaudeUsage, extractOpencodeUsage, extractPiUsage, type ExtractResult } from "../../src/usage/extract";
import { isPayload } from "../../src/usage/payload";
import { buildUsageReport } from "../../src/usage/rollup";
import { IN, PRICES, WINDOW, amt, claudeRec, ctx, ev, opencodeDb, payload, src, tmp, touch, writeJsonl } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

const options = { window: WINDOW, board: null, boardPath: "", prices: PRICES, generatedAt: WINDOW.until };

function report({ source, events, requestSessions }: ExtractResult) {
  expect(source.failed).toBeNull();
  return buildUsageReport({ ...options, groupBy: ["project"], offline: [],
    payloads: [payload(source.host, { sources: [source], events, requestSessions })] });
}

function pi(missing: boolean) {
  const message = (id: string, fields: object) => ({ type: "message", timestamp: IN, id,
    message: { role: "assistant", provider: "openai", model: "gpt-test", ...fields } });
  const rows = [
    { type: "session", id: "pi-session", timestamp: IN },
    message("question", { role: "user", content: "query" }),
    message("error", { stopReason: "error", errorMessage: "offline", content: [] }),
    { type: "model_change", timestamp: IN, modelId: "gpt-test" },
    message("known", { responseId: "known", usage: { input: 5, output: 2 } }),
  ];
  if (missing) rows.push(message("answer", { responseId: "missing", stopReason: "stop",
    content: [{ type: "text", text: "answer" }] }));
  return extractPiUsage([touch(writeJsonl(join(root, "pi.jsonl"), rows))], ctx("pi"));
}

function claude(missing: boolean) {
  const response = (id: string, model = "claude-test") => {
    const row = claudeRec({ session: "s", id, model, input: 5, output: 2 });
    Reflect.deleteProperty(row.message as object, "usage");
    return row;
  };
  const rows = [
    { type: "user", timestamp: IN, message: { role: "user", content: "query" } },
    { type: "system", subtype: "compact_boundary", timestamp: IN },
    { ...response("error", "<synthetic>"), isApiErrorMessage: true },
    response("known"), claudeRec({ session: "s", id: "known", input: 5, output: 2 }),
  ];
  if (missing) rows.push(response("missing"), response("missing"));
  return extractClaudeUsage([touch(writeJsonl(join(root, "claude.jsonl"), rows))], ctx("claude"));
}

function opencode(missing: boolean) {
  const path = opencodeDb(join(root, "oc.db"), "oc", [
    { id: "user", role: "user" }, { id: "known", input: 5, output: 2 }, { id: "error" },
    ...(missing ? [{ id: "missing" }] : []),
  ]);
  const db = new Database(path);
  try {
    db.exec(`UPDATE message SET data = json_remove(data, '$.tokens') WHERE id IN ('missing', 'error');
      UPDATE message SET data = json_set(data, '$.finish', 'stop') WHERE id = 'missing';
      UPDATE message SET data = json_set(data, '$.error', json('{"name":"APIError"}')) WHERE id = 'error'`);
  } finally {
    db.close();
  }
  return extractOpencodeUsage(path, ctx("opencode"));
}

for (const [agent, read] of Object.entries({ pi, claude, opencode })) {
  test("G3 " + agent + " keeps one unknown response without a usage object", () => {
    const r = report(read(true));
    expect(r.totals).toMatchObject({ events: 2, unknownTokenEvents: 1, tokens: { total: 7 } });
    expect(r.reconcile).toMatchObject({ ok: true, complete: false, failedSources: ["main2/" + agent + ":main"] });
  });

  test("G3 " + agent + " ignores non-responses and counts a measured request once", () => {
    const r = report(read(false));
    expect(r.totals).toMatchObject({ events: 1, unknownTokenEvents: 0, tokens: { total: 7 } });
    expect(r.reconcile).toMatchObject({ ok: true, complete: true, failedSources: [] });
  });
}

function peer() {
  return payload("peer", {
    events: [ev({ host: "peer", input: 3 })],
    sources: [src("peer", "claude:main", { raw: amt(1, 3), shipped: amt(1, 3) })],
    requestSessions: ["claude|s1", "claude|owner"],
  });
}

test("G5 an unsupported peer key cannot suppress the owner's session fallback", async () => {
  const previous = process.env.OAS_NO_HOSTS;
  delete process.env.OAS_NO_HOSTS;
  try {
    const config = { agents: [], host_name: "local", hosts: [
      { name: "peer", enabled: true, ssh: "peer", oas: "oas", timeout_s: 5 },
    ] } as Config;
    const fleet = await collectFleetUsage(config, { adapters: [{
      agent: "claude", alias: "main", version: "1", listSessions: async () => [],
      getUsage: () => ({
        events: [ev({ sessionId: "owner", granularity: "session", requestId: null, input: 17 })],
        source: src("", "claude:main", { raw: amt(1, 17), shipped: amt(1, 17) }), requestSessions: [],
      }),
    }] }, WINDOW, { stateDir: join(root, "empty"), quotaPath: join(root, "missing"),
      runRemote: async () => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(peer()) }) });
    const r = buildUsageReport({ ...options, ...fleet, groupBy: ["host"] });
    expect(r.groups.map(g => [g.key.host, g.tokens.total])).toEqual([["local", 17]]);
    expect(fleet.offline.map(h => h.name)).toEqual(["peer"]);
    expect(r.reconcile).toMatchObject({ ok: true, complete: false, failedSources: ["peer"] });
  } finally {
    if (previous === undefined) delete process.env.OAS_NO_HOSTS;
    else process.env.OAS_NO_HOSTS = previous;
  }
});

test("G5 another agent's excluded requests cannot support a Claude claim", () => {
  const p = peer();
  p.sources.push(src("peer", "pi:main", { raw: amt(1, 7), outOfWindow: amt(1, 7) }));
  expect(isPayload(p, WINDOW)).toBeFalse();
});

test("G5 superseded stream fragments cannot support another request session", () => {
  const p = peer();
  Object.assign(p.sources[0], { raw: amt(2, 6), superseded: amt(1, 3) });
  expect(isPayload(p, WINDOW)).toBeFalse();
});

test("G5 pre-window and undated evidence supports exactly two additional claims across aliases", () => {
  const p = peer();
  p.sources.push(src("peer", "claude:other", { raw: amt(1, 7), outOfWindow: amt(1, 7) }));
  expect(isPayload(p, WINDOW)).toBeTrue();
  Object.assign(p.sources[0], { raw: amt(2, 8), undated: amt(1, 5) });
  p.requestSessions.push("claude|undated");
  expect(isPayload(p, WINDOW)).toBeTrue();
  p.requestSessions.push("claude|extra");
  expect(isPayload(p, WINDOW)).toBeFalse();
});

for (const parent of ["DYS-26", "OPS-413-fix-bug"]) {
  test("G7 ordinary parent " + parent + " preserves an unrelated leaf", () => {
    expect(resolveProject(join(root, "review", parent, "billing-api"))).toBe("billing-api");
  });
}

for (const leaf of ["DYS-26", "wt-DYS-26", "DYS-26-fix-bug", "OPS-413-retry-build"]) {
  test("G7 missing review path without repository evidence stays unattributed: " + leaf, () => {
    expect(resolveProject(join(root, "review", leaf))).toBeNull();
  });
}

test("G7 missing ticket paths never become report rows or invent a repository from a task description", () => {
  const rows = ["DYS-26", "wt-DYS-26", "DYS-26-paperclip-configuration", "DYS-26-fix-bug"].map((leaf, i) => {
    const cwd = join(root, "review", leaf);
    if (i === 2) rememberProject(cwd, "paperclip-configuration");
    return touch(writeJsonl(join(root, i + ".jsonl"), [claudeRec({
      id: "msg" + i, session: "s" + i, cwd, input: 2 ** i, output: 0,
    })]));
  });
  const r = report(extractClaudeUsage(rows, ctx("claude")));
  expect(r.groups.map(g => [g.key.project, g.tokens.total])).toEqual([
    ["unattributed", 11], ["paperclip-configuration", 4],
  ]);
});

test("G7 explicit worktrees convention preserves a multi-part repository suffix", () => {
  expect(resolveProject(join(root, "worktrees", "OPS-413-billing-api"))).toBe("billing-api");
});
