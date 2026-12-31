// OAS-6 G1–3. Exercise the metadata that survives extraction and transport.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { formatUsageText } from "../../src/cli/usage";
import { extractClaudeUsage, extractCodexUsage, extractHermesUsage, extractPiUsage,
  statsRowsToUsage, type ExtractResult } from "../../src/usage/extract";
import { buildUsageReport } from "../../src/usage/rollup";
import { IN, IN_S, OUT, PRICES, PROMPT, SECRET, WINDOW, claudeRec, codexDb, codexRollout,
  ctx, hermesDb, payload, piFile, tmp, touch, writeJsonl } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

function report(...reads: ExtractResult[]) {
  const hosts = new Map<string, ReturnType<typeof payload>>();
  for (const { source, events, requestSessions } of reads) {
    expect(source.failed).toBeNull();
    const p = hosts.get(source.host) ?? payload(source.host);
    p.sources.push(source);
    p.events.push(...events);
    p.requestSessions.push(...requestSessions);
    hosts.set(source.host, p);
  }
  const wire = JSON.stringify([...hosts.values()]);
  for (const marker of [SECRET, PROMPT]) expect(wire.includes(marker)).toBeFalse();
  const r = buildUsageReport({ payloads: JSON.parse(wire), offline: [], groupBy: ["project"],
    window: WINDOW, board: null, boardPath: "", prices: PRICES, generatedAt: WINDOW.until });
  expect(r.reconcile.ok).toBeTrue();
  return r;
}

function pi(alias: string, responseId?: string, text = PROMPT) {
  const file = writeJsonl(join(root, alias + ".jsonl"), [
    { type: "session", id: alias, timestamp: IN, cwd: root },
    ...[0, 1].map(i => ({ type: "message", id: alias + i, timestamp: new Date(IN_S * 1000 + i * 1234).toISOString(),
      message: { role: "assistant", provider: "openai", model: "gpt-test",
        responseId: responseId && responseId + i, content: [{ type: "text", text: text + i }],
        usage: { input: 7, output: 3, totalTokens: 10, cost: { total: 0.25 } } } })),
  ]);
  return extractPiUsage([touch(file)], ctx("pi", alias));
}

test("Pi mirrors with rewritten session and entry IDs retain both equal turns exactly once", () => {
  const r = report(pi("one"), pi("two"));
  expect(r.reconcile.raw.tokens).toBe(40);
  expect(r.reconcile.kept).toEqual({ tokens: 20, events: 2, measuredUsd: 0.5 });
  expect(r.reconcile.sources.reduce((n, s) => n + s.duplicates.events, 0)).toBe(2);
});

test("Pi distinct content survives identical timestamps, amounts and model", () => {
  expect(report(pi("one"), pi("two", undefined, SECRET)).totals.tokens.total).toBe(40);
});

test("Pi provider IDs override matching content and different local IDs", () => {
  const r = report(pi("one", "resp_A"), pi("two", "resp_B"), pi("three", "resp_A", SECRET));
  expect(r.totals.events).toBe(4);
  expect(r.totals.tokens.total).toBe(40);
});

test("copied Codex rollout under another thread and host counts once", () => {
  const a = touch(codexRollout(join(root, "first.jsonl"), [
    { ts: IN, input: 8, output: 2, cached: 1, reasoning: 0 },
    { ts: "2026-12-20T10:01:00Z", input: 16, output: 4, cached: 2, reasoning: 0 },
  ]));
  const b = join(root, "second.jsonl");
  copyFileSync(a, b);
  const read = (id: string, rollout: string) => extractCodexUsage(codexDb(join(root, id + ".db"),
    [{ id, updated: IN_S + 60, rollout, tokens: 20 }]), ctx("codex", "main", id));
  const r = report(read("first", a), read("second", touch(b)));
  expect(r.reconcile.raw.tokens).toBe(40);
  expect(r.totals).toMatchObject({ events: 2, sessions: 1, tokens: { total: 20 } });
});

const after = "2027-01-01T00:00:00.000Z";
function stats(total: number | null, started = IN, ended = IN, alias = "main") {
  return statsRowsToUsage([{ agent: "grok", alias, id: alias, project: "sample", model: "gpt-test",
    started, ended, messages: 2, activeMs: null, tools: null, mcp: null, skills: null,
    tokens: total === null ? null : { total, in: null, out: null, cacheRead: null, cacheWrite: null },
  }], ctx("grok", alias));
}

test("equal coarse summaries without request evidence remain separate and flag ambiguity", () => {
  const r = report(stats(12), stats(12, IN, IN, "other"));
  expect(r.totals.tokens.total).toBe(24);
  expect(JSON.stringify(r)).toMatch(/ambig\w*":(?:true|[1-9]|\[[^\]])|ambiguous (?:copies|sessions|duplicates)/i);
});

const request = () => extractPiUsage([touch(piFile(join(root, "real.jsonl"), "req",
  [{ id: "e", responseId: "resp", input: 4, output: 3 }]))], ctx("pi"));

test("request-only time attribution is exact", () => {
  expect(report(request())).toMatchObject({ timing: {
    approximate: false, requestTokens: 7, approximateTokens: 0, crossingSessions: 0,
  } });
});

for (const agent of ["stats", "hermes", "codex"]) {
  test(agent + " start before since warns, retains end-attributed tokens and separates request amounts", () => {
    const db = join(root, "sessions.db");
    const edge = agent === "stats" ? stats(13, OUT) : agent === "hermes"
      ? extractHermesUsage(hermesDb(db, [{ id: "h", started: Date.parse(OUT) / 1000, ended: IN_S, input: 10, output: 3 }]), ctx(agent))
      : extractCodexUsage(codexDb(db, [{ id: "c", updated: Date.parse(WINDOW.since) / 1000 + 10, tokens: 13 }]), ctx(agent));
    const r = report(edge, request(), stats(5, IN, IN, "inside"));
    expect(r.totals.tokens.total).toBe(25);
    expect(r).toMatchObject({ timing: { approximate: true, requestTokens: 7, approximateTokens: 18, crossingSessions: 1 } });
  });
}

test("until crossing warns even though end attribution excludes the session", () => {
  const r = report(stats(17, IN, after), stats(11, OUT, OUT, "before"), request());
  expect(r.reconcile.sources[0].rollupOutOfWindow.tokens).toBe(17);
  expect(r.totals.tokens.total).toBe(7);
  expect(r).toMatchObject({ timing: { approximate: true, approximateTokens: 0, requestTokens: 7, crossingSessions: 1 } });
});

test("text identifies approximate attribution and reports a window crossing beyond the static legend", () => {
  const text = formatUsageText(report(stats(13, OUT)));
  expect(text).toMatch(/approximate/i);
  expect(text).toMatch(/session.*(?:end|last|update)|(?:end|last|update).*session/i);
  expect(text).toMatch(/(?:cross|boundar|edge).*\b1\b|\b1\b.*(?:cross|boundar|edge)/i);
});

function unknown(read: ExtractResult) {
  const r = report(read, request());
  expect(r.totals.tokens.total).toBe(7);
  expect(r.totals.events).toBe(2);
  expect(r.reconcile.failedSources).toEqual(["main2/" + read.source.source]);
  expect(r.reconcile.complete).toBeFalse();
  expect(r.totals).toMatchObject({ unknownTokenEvents: 1 });
}

test("missing stats count marks the retained source incomplete", () => unknown(stats(null)));

test("SQL NULL counters in Hermes are unknown", () => {
  const path = hermesDb(join(root, "h.db"), [{ id: "h", started: IN_S, input: 0, output: 0 }]);
  const db = new Database(path);
  db.exec("UPDATE sessions SET input_tokens=NULL, output_tokens=NULL, cache_read_tokens=NULL, cache_write_tokens=NULL, reasoning_tokens=NULL");
  db.close();
  unknown(extractHermesUsage(path, ctx("hermes")));
});

test("empty Claude assistant usage is unknown", () => {
  const rec = claudeRec({ id: "msg", session: "s", input: 0, output: 0 });
  Object.assign(rec.message as object, { usage: {} });
  unknown(extractClaudeUsage([touch(writeJsonl(join(root, "c.jsonl"), [rec]))], ctx("claude")));
});

test("empty Pi usage is unknown", () => {
  const file = writeJsonl(join(root, "empty.jsonl"), [{ type: "session", id: "missing" },
    { type: "message", id: "x", timestamp: IN, message: { role: "assistant", usage: {} } }]);
  unknown(extractPiUsage([touch(file)], ctx("pi", "empty")));
});

test("explicit zero, excluded unknown and superseded unknown do not mark a source incomplete", () => {
  const zero = stats(0);
  const old = stats(null, OUT, OUT, "old");
  const shadow = stats(null, IN, IN, "shadow");
  const known = stats(9, IN, IN, "other");
  known.events[0].sessionId = shadow.events[0].sessionId;
  const r = report(zero, old, shadow, known);
  expect(r.reconcile).toMatchObject({ complete: true, failedSources: [] });
  expect(r.totals).toMatchObject({ events: 2, tokens: { total: 9 }, unknownTokenEvents: 0 });
});

test("nullable Codex thread total without rollout remains unknown", () => {
  const path = join(root, "threads.db");
  const db = new Database(path);
  db.exec("CREATE TABLE threads (id TEXT, cwd TEXT, model TEXT, tokens_used INTEGER, created_at INTEGER, updated_at INTEGER, rollout_path TEXT)");
  db.run("INSERT INTO threads VALUES ('t', NULL, 'gpt-test', NULL, ?, ?, NULL)", [IN_S, IN_S]);
  db.close();
  unknown(extractCodexUsage(path, ctx("codex")));
});

test("explicit zero in a Pi assistant usage record is known", () => {
  const file = piFile(join(root, "zero.jsonl"), "zero", [{ id: "entry", input: 0, output: 0 }]);
  const r = report(extractPiUsage([touch(file)], ctx("pi")));
  expect(r.reconcile).toMatchObject({ complete: true, failedSources: [] });
  expect(r.totals).toMatchObject({ events: 1, tokens: { total: 0 }, unknownTokenEvents: 0 });
});
