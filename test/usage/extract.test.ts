/** RED: per-agent extractors (plan rules R1, R2, R5, R5b). Module: src/usage/extract.ts. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { UsageEvent } from "../../src/usage/types";
import {
  IN, IN_S, OUT, OUT_S, agyStep, agySummariesDb, agyTranscript, amt, claudeRec, claudeStreamRecords, codexDb, codexRollout, ctx, expectAmount, hermesDb, load,
  opencodeDb, piFile, tmp, tokensOf, writeJsonl, writeText,
} from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

const extract = () => load("usage/extract");
const sum = (events: UsageEvent[]) => events.reduce((n, e) => n + tokensOf(e), 0);

describe("extractClaudeUsage", () => {
  const fixture = () =>
    writeJsonl(join(root, "p", "sess-c1.jsonl"), [
      ...claudeStreamRecords(),
      claudeRec({ id: "msg_old", session: "sess-c1", ts: OUT, input: 7, output: 3 }), // 7+3 = 10
      claudeRec({ id: "msg_nots", session: "sess-c1", ts: null, input: 4, output: 1 }), // 4+1 = 5
    ]);

  test("stream repeats of one message.id keep the last record; thinking is split out of output", async () => {
    const r = (await extract()).extractClaudeUsage([fixture()], ctx("claude"));
    const first = r.events.find((e: UsageEvent) => e.requestId === "msg_1");
    expect(first).toMatchObject({
      host: "main2", agent: "claude", alias: "main", sessionId: "sess-c1", granularity: "request", ts: IN,
      model: "claude-test", project: "proj-alpha",
      input: 100,
      output: 30, // output_tokens 50 - thinking 20
      reasoning: 20,
      cacheRead: 1000,
      cacheWrite: 200,
      cacheWrite1h: 50,
      measuredUsd: null,
    });
    expect(tokensOf(first)).toBe(1350); // 100+30+1000+200+20
    expect(r.events.length).toBe(2); // msg_1, msg_2
  });

  test("source accounting: raw = superseded + outOfWindow + undated + shipped", async () => {
    const { source, events, requestSessions } = (await extract()).extractClaudeUsage([fixture()], ctx("claude"));
    expect(source).toMatchObject({ host: "main2", source: "claude:main", failed: null });
    expectAmount(expect, source.raw, amt(6, 4045)); // 1310+1320+1350+50+10+5
    expectAmount(expect, source.superseded, amt(2, 2630)); // 1310+1320
    expectAmount(expect, source.outOfWindow, amt(1, 10));
    expectAmount(expect, source.undated, amt(1, 5));
    expectAmount(expect, source.shipped, amt(2, 1400)); // 1350+50
    expect(sum(events)).toBe(1400);
    expect(requestSessions).toContain("claude|sess-c1");
  });

  test("requestSessions is pre-window: a file with only old records still lists its session", async () => {
    const f = writeJsonl(join(root, "p", "sess-old.jsonl"), [claudeRec({ id: "m", session: "sess-old", ts: OUT, input: 1, output: 1 })]);
    const r = (await extract()).extractClaudeUsage([f], ctx("claude"));
    expect(r.events).toEqual([]);
    expect(r.requestSessions).toEqual(["claude|sess-old"]);
  });

  test("unreadable file sets source.failed and does not throw", async () => {
    const r = (await extract()).extractClaudeUsage([join(root, "missing.jsonl")], ctx("claude"));
    expect(typeof r.source.failed).toBe("string");
    expect(r.events).toEqual([]);
  });
});

describe("extractCodexUsage", () => {
  const fixture = () => {
    const roll = codexRollout(join(root, "roll-1.jsonl"), [
      { ts: IN, input: 1000, cached: 400, output: 200, reasoning: 50 },
      { ts: IN, input: 2500, cached: 1400, cacheWrite: 100, output: 500, reasoning: 120 },
    ]);
    const oldRoll = codexRollout(join(root, "roll-old.jsonl"), [{ ts: OUT, input: 30, cached: 0, output: 5, reasoning: 0 }]);
    return codexDb(join(root, "state_5.sqlite"), [
      { id: "thr-1", tokens: 3000, updated: IN_S, rollout: roll },
      { id: "thr-oldroll", tokens: 35, updated: OUT_S, rollout: oldRoll },
      { id: "thr-norollout", tokens: 777, updated: IN_S },
      { id: "thr-oldsession", tokens: 55, updated: OUT_S },
    ]);
  };

  test("rollout token_count: per-turn deltas, input minus cached, output minus reasoning", async () => {
    const r = (await extract()).extractCodexUsage(fixture(), ctx("codex"));
    const turns = r.events.filter((e: UsageEvent) => e.sessionId === "thr-1");
    expect(turns.length).toBe(2);
    // turn 1: input 1000-400, cacheRead 400, output 200-50, reasoning 50 = 1200
    expect(turns[0]).toMatchObject({ granularity: "request", input: 600, cacheRead: 400, output: 150, reasoning: 50, ts: IN, model: "gpt-test", project: "proj-codex" });
    expect(turns[0].cacheWrite ?? 0).toBe(0);
    // turn 2 deltas: in 1500, cached 1000, cw 100, out 300, reasoning 70
    // input 1500-1000 = 500, output 300-70 = 230; total 500+1000+100+230+70 = 1900
    expect(turns[1]).toMatchObject({ input: 500, cacheRead: 1000, cacheWrite: 100, output: 230, reasoning: 70 });
    expect(turns[0].requestId).toMatch(/^thr-1#\d+$/);
    expect(turns[1].requestId).toMatch(/^thr-1#\d+$/);
    expect(turns[0].requestId).not.toBe(turns[1].requestId);
  });

  test("thread without rollout is a session-level totalOnly event, shipped even outside the window", async () => {
    const r = (await extract()).extractCodexUsage(fixture(), ctx("codex"));
    const s = r.events.find((e: UsageEvent) => e.sessionId === "thr-norollout");
    expect(s).toMatchObject({ granularity: "session", requestId: null, totalOnly: 777, ts: IN });
    expect(s.input).toBeNull();
    expect(s.output).toBeNull();
    expect(r.events.some((e: UsageEvent) => e.sessionId === "thr-oldsession")).toBe(true);
  });

  test("source accounting counts every delta and every no-rollout thread; requestSessions only rollout threads", async () => {
    const r = (await extract()).extractCodexUsage(fixture(), ctx("codex"));
    expectAmount(expect, r.source.raw, amt(5, 3967)); // 1200+1900+35+777+55
    expectAmount(expect, r.source.outOfWindow, amt(1, 35)); // old rollout turn 30+5
    expectAmount(expect, r.source.shipped, amt(4, 3932)); // 1200+1900+777+55
    expect([...r.requestSessions].sort()).toEqual(["codex|thr-1", "codex|thr-oldroll"]);
  });

  test("corrupt database sets source.failed and does not throw", async () => {
    const bad = writeText(join(root, "bad.sqlite"), "this is not a database, only text ".repeat(20));
    const r = (await extract()).extractCodexUsage(bad, ctx("codex"));
    expect(typeof r.source.failed).toBe("string");
    expect(r.events).toEqual([]);
  });
});

describe("extractOpencodeUsage", () => {
  test("assistant rows: tokens, measured cost only when > 0, provider and model; window at source", async () => {
    const db = opencodeDb(join(root, "opencode.db"), "oc-1", [
      { id: "m1", input: 100, output: 20, reasoning: 5, read: 30, write: 10, cost: 0.5 }, // 165
      { id: "m2", input: 50, output: 10, cost: 0, provider: "openai", model: "gpt-test" }, // 60
      { id: "m3", role: "user" },
      { id: "m4", ts: OUT, input: 1, output: 1, cost: 0.25 }, // 2
    ]);
    const r = (await extract()).extractOpencodeUsage(db, ctx("opencode"));
    expect(r.events.map((e: UsageEvent) => e.requestId).sort()).toEqual(["m1", "m2"]);
    const m1 = r.events.find((e: UsageEvent) => e.requestId === "m1");
    expect(m1).toMatchObject({
      sessionId: "oc-1", granularity: "request", ts: IN, provider: "anthropic", model: "claude-test", project: "proj-beta",
      input: 100, output: 20, reasoning: 5, cacheRead: 30, cacheWrite: 10, measuredUsd: 0.5,
    });
    expect(r.events.find((e: UsageEvent) => e.requestId === "m2").measuredUsd).toBeNull();
    expectAmount(expect, r.source.raw, amt(3, 227, 0.75)); // 165+60+2 ; 0.5+0.25
    expectAmount(expect, r.source.outOfWindow, amt(1, 2, 0.25));
    expectAmount(expect, r.source.shipped, amt(2, 225, 0.5));
    expect(r.requestSessions).toEqual(["opencode|oc-1"]);
  });
});

describe("extractPiUsage", () => {
  test("requestId = responseId, else sessionId#entryId; cost.total is measured", async () => {
    const f = piFile(join(root, "pi", "a.jsonl"), "pi-s1", [
      { id: "aaaa1111", responseId: "resp_1", input: 10, output: 5, cacheRead: 100, cost: 0.02 }, // 115
      { id: "bbbb2222", input: 20, output: 6, cacheWrite: 4 }, // 30
    ]);
    const r = (await extract()).extractPiUsage([f], ctx("pi", "pi"));
    expect(r.events.map((e: UsageEvent) => e.requestId)).toEqual(["resp_1", "pi-s1#bbbb2222"]);
    expect(r.events[0]).toMatchObject({
      sessionId: "pi-s1", granularity: "request", provider: "openai", model: "gpt-test", project: "proj-gamma",
      input: 10, output: 5, cacheRead: 100, measuredUsd: 0.02,
    });
    expect(r.events[1]).toMatchObject({ cacheWrite: 4, measuredUsd: null });
    expectAmount(expect, r.source.raw, amt(2, 145, 0.02)); // 115+30
    expect(r.requestSessions).toEqual(["pi|pi-s1"]);
  });
});

describe("extractHermesUsage", () => {
  test("session-level: output = output_tokens - reasoning_tokens (>= 0), actual cost is measured, unfiltered", async () => {
    const db = hermesDb(join(root, "hermes.db"), [
      { id: "h1", started: IN_S, input: 100, output: 80, cacheRead: 40, cacheWrite: 10, reasoning: 30, cost: 0.12 },
      { id: "h2", started: OUT_S, input: 5, output: 2, reasoning: 9 },
    ]);
    const r = (await extract()).extractHermesUsage(db, ctx("hermes", "default"));
    const h1 = r.events.find((e: UsageEvent) => e.sessionId === "h1");
    expect(h1).toMatchObject({
      granularity: "session", requestId: null, provider: "openai", model: "gpt-test", project: "proj-delta",
      input: 100,
      output: 50, // 80 - 30
      reasoning: 30, cacheRead: 40, cacheWrite: 10, measuredUsd: 0.12,
      ts: new Date((IN_S + 60) * 1000).toISOString(), // ended ?? started
    });
    const h2 = r.events.find((e: UsageEvent) => e.sessionId === "h2");
    expect(h2.output).toBe(0); // max(0, 2 - 9)
    expect(h2.measuredUsd).toBeNull();
    expectAmount(expect, r.source.raw, amt(2, 244, 0.12)); // (100+50+40+10+30) + (5+0+9)
    expectAmount(expect, r.source.shipped, amt(2, 244, 0.12));
    expectAmount(expect, r.source.outOfWindow, amt(0, 0));
    expect(r.requestSessions).toEqual([]);
  });
});

describe("statsRowsToUsage (fallback)", () => {
  const row = (id: string, agent: string, tokens: object, started: string | null, ended: string | null) => ({
    id, agent, alias: "a", project: "proj-f", model: "m", started, ended, messages: 1, activeMs: 0, tokens,
    tools: null, mcp: null, skills: null,
  });

  test("session-level events; totalOnly only when there are no kinds; ts = ended ?? started", async () => {
    const r = (await extract()).statsRowsToUsage(
      [
        row("g1", "grok", { total: 100, in: null, out: null, cacheRead: null, cacheWrite: null }, OUT, IN),
        row("g2", "grok", { total: 30, in: 20, out: 10, cacheRead: null, cacheWrite: null }, OUT, null),
      ],
      ctx("grok", "a"),
    );
    expect(r.events[0]).toMatchObject({ sessionId: "g1", granularity: "session", requestId: null, totalOnly: 100, ts: IN });
    expect(r.events[0].input).toBeNull();
    expect(r.events[1]).toMatchObject({ sessionId: "g2", input: 20, output: 10, totalOnly: null, ts: OUT });
    expectAmount(expect, r.source.raw, amt(2, 130)); // 100 + 20+10
    expectAmount(expect, r.source.shipped, amt(2, 130));
    expect(r.requestSessions).toEqual([]);
  });
});

test("antigravity resolves the project from the workspace URI", async () => {
  const sid = "12345678-1234-4321-9876-123456789abc";
  agyTranscript(root, sid, [agyStep({ step: 1, model: "gemini-test", input: 5, output: 6 })]);
  agySummariesDb(root, [[sid, ["file:///x/repo-wt-a"]]]);
  const { events } = (await extract()).extractAntigravityUsage(root, ctx("antigravity"));
  expect(events).toHaveLength(1);
  expect(events[0].project).toBe("repo");
});
