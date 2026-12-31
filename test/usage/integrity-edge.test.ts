// OAS-6. Only stable evidence can suppress copies. Preserve token totals across the wire.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { extractCodexUsage, extractPiUsage, type ExtractResult } from "../../src/usage/extract";
import { isPayload } from "../../src/usage/payload";
import { buildUsageReport } from "../../src/usage/rollup";
import { IN, IN_S, PRICES, PROMPT, SECRET, WINDOW, codexDb, ctx, payload, tmp, touch, writeJsonl } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

function wire({ source, events, requestSessions }: ExtractResult) {
  expect(source.failed).toBeNull();
  const json = JSON.stringify(payload(source.host, { sources: [source], events, requestSessions }));
  for (const value of [PROMPT, SECRET]) expect(json).not.toContain(value);
  const p = JSON.parse(json);
  expect(isPayload(p, WINDOW)).toBeTrue();
  return p;
}

function report(...reads: ExtractResult[]) {
  const r = buildUsageReport({ payloads: reads.map(wire), offline: [], groupBy: ["host"],
    window: WINDOW, board: null, boardPath: "", prices: PRICES, generatedAt: WINDOW.until });
  expect(r.reconcile.ok).toBeTrue();
  return r;
}

function codex(host: string, call: object) {
  const rollout = touch(writeJsonl(join(root, host + ".jsonl"), [
    { timestamp: IN, type: "response_item", payload: { type: "message", role: "user", content: [PROMPT] } },
    { timestamp: IN, type: "response_item", payload: call },
    { timestamp: IN, type: "event_msg", payload: { type: "token_count", info: {
      total_token_usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 },
    } } },
  ]));
  return extractCodexUsage(codexDb(join(root, host + ".db"), [
    { id: host, updated: IN_S, tokens: 10, rollout },
  ]), ctx("codex", "main", host));
}

const custom = { type: "custom_tool_call", name: "apply_patch", input: SECRET };
for (const [field, change] of Object.entries({ input: { input: PROMPT }, name: { name: "edit" },
  type: { type: "function_call", arguments: SECRET, input: undefined } })) {
  test("Codex preserves distinct tool calls differing in " + field, () => {
    const r = report(codex("a", custom), codex("b", { ...custom, ...change }));
    expect(r.totals.tokens.total).toBe(20);
    expect(r.ambiguousCopies).toBeFalse();
  });
}

test("Codex identical custom calls under different thread IDs count once", () => {
  expect(report(codex("a", custom), codex("b", custom)).totals.tokens.total).toBe(10);
});

function pi(host: string, ids: string[], content?: string, usage: object = { input: 4, output: 6 }, responseId?: string) {
  const files = ids.map(id => touch(writeJsonl(join(root, host, id + ".jsonl"), [
    { type: "session", id, timestamp: IN },
    { type: "message", id: "entry", timestamp: IN, message: { role: "assistant", model: "gpt-test",
      content: content && [{ type: "text", text: content }], usage, responseId } },
  ])));
  return extractPiUsage(files, ctx("pi", "main", host));
}

test("Pi matching local session and entry IDs without evidence retain both and warn", () => {
  const r = report(pi("a", ["same"]), pi("b", ["same"]));
  expect(r).toMatchObject({ ambiguousCopies: true, totals: { events: 2, tokens: { total: 20 } } });
});

test("Pi provider ID remains global even without content", () => {
  const r = report(pi("a", ["one"], undefined, undefined, "resp"), pi("b", ["two"], undefined, undefined, "resp"));
  expect(r).toMatchObject({ ambiguousCopies: false, totals: { events: 1 } });
});

for (const reverse of [false, true]) {
  test("Pi warns for one weak and one strong store in " + (reverse ? "reverse" : "forward") + " order", () => {
    const reads = [pi("a", ["one"], PROMPT), pi("b", ["two"])];
    const r = report(...(reverse ? reads.reverse() : reads));
    expect(r.totals.tokens.total).toBe(20);
    expect(r.ambiguousCopies).toBeTrue();
  });

  test("Pi keeps both occurrences from the larger store " + (reverse ? "first" : "last"), () => {
    const reads = [pi("a", ["one"], PROMPT), pi("b", ["two", "three"], PROMPT)];
    const r = report(...(reverse ? reads.reverse() : reads));
    expect(r.groups.map(g => [g.key.host, g.tokens.total])).toEqual([["b", 20]]);
    expect(r.reconcile.sources.find(s => s.host === "a")?.duplicates.tokens).toBe(10);
    expect(r.ambiguousCopies).toBeFalse();
  });
}

test("Pi distinct strong evidence overrides matching local IDs without a warning", () => {
  const r = report(pi("a", ["same"], PROMPT), pi("b", ["same"], SECRET));
  expect(r).toMatchObject({ ambiguousCopies: false, totals: { events: 2 } });
});

for (const usage of [{ input: 4 }, { input: 4, output: 2 }, { input: 4, output: 2, cacheRead: 0, cacheWrite: 0 }]) {
  test("Pi retains larger total without double counting " + JSON.stringify(usage), () => {
    const r = report(pi("a", ["one"], PROMPT, { ...usage, totalTokens: 10 }));
    expect(r.reconcile.raw.tokens).toBe(10);
    expect(r.totals.tokens.total).toBe(10);
  });
}

test("Pi preserves complete input and output without optional cache counters", () => {
  const read = pi("a", ["one"], PROMPT, { input: 4, output: 6, totalTokens: 10 });
  expect(wire(read).events[0]).toMatchObject({ input: 4, output: 6, totalOnly: null });
});

test("peer rejects February 30 even when its normalized date lies in the window", () => {
  const p = wire(pi("peer", ["one"]));
  const window = { since: "2026-02-01T00:00:00Z", until: "2026-03-31T00:00:00Z" };
  p.window = window;
  p.events[0].ts = "2026-03-02T10:00:00Z";
  expect(isPayload(p, window)).toBeTrue();
  p.events[0].ts = "2026-02-30T10:00:00Z";
  expect(isPayload(p, window)).toBeFalse();
});
