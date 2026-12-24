/** RED: dedup (R4) and pricing (R8). Modules: src/usage/dedupe.ts, src/usage/price.ts. */
import { describe, expect, test } from "bun:test";
import type { UsageEvent } from "../../src/usage/types";
import { IN, OUT, PRICES, ev, load } from "./fixtures";

const dedupe = async (events: UsageEvent[], requestSessions: string[] = []) =>
  (await load("usage/dedupe")).dedupeEvents(events, new Set(requestSessions));

describe("dedupeEvents", () => {
  test("claude session mirrored on 2 hosts: one copy kept (lexical host on tie)", async () => {
    const a = ev({ host: "main4", requestId: "msg_1", input: 5 });
    const b = ev({ host: "main2", requestId: "msg_1", input: 5 });
    const r = await dedupe([a, b], ["claude|s1"]);
    expect(r.kept).toEqual([b]);
    expect(r.removed).toEqual([a]);
  });

  test("retry of a message.id replayed in another session file: most complete copy kept", async () => {
    const partial = ev({ sessionId: "s1", requestId: "msg_1", input: 5, output: 1 });
    const full = ev({ sessionId: "s2", requestId: "msg_1", input: 5, output: 9 });
    const r = await dedupe([partial, full]);
    expect(r.kept).toEqual([full]);
    expect(r.removed).toEqual([partial]);
  });

  test("pi: colliding entry ids in 2 different sessions are NOT deduped", async () => {
    const a = ev({ agent: "pi", sessionId: "pi-s1", requestId: "pi-s1#aaaa1111", input: 1 });
    const b = ev({ agent: "pi", sessionId: "pi-s2", requestId: "pi-s2#aaaa1111", input: 1 });
    const r = await dedupe([a, b]);
    expect(r.kept.length).toBe(2);
    expect(r.removed).toEqual([]);
  });

  test("pi: same responseId in 2 sessions (fork) is deduped", async () => {
    const a = ev({ agent: "pi", sessionId: "pi-s1", requestId: "resp_1", input: 1 });
    const b = ev({ agent: "pi", sessionId: "pi-s2", requestId: "resp_1", input: 1 });
    const r = await dedupe([a, b]);
    expect(r.kept.length).toBe(1);
    expect(r.removed.length).toBe(1);
  });

  test("stale mirror: older smaller session-level copy removed, larger kept", async () => {
    const s = { agent: "hermes", sessionId: "h1", requestId: null, granularity: "session" as const };
    const stale = ev({ ...s, host: "main2", ts: OUT, input: 10 });
    const fresh = ev({ ...s, host: "main4", ts: IN, input: 90 });
    const r = await dedupe([stale, fresh]);
    expect(r.kept).toEqual([fresh]);
    expect(r.removed).toEqual([stale]);
  });

  test("session-level copy removed when the session has request records anywhere (even none shipped)", async () => {
    const mirror = ev({ host: "main4", agent: "codex", sessionId: "t1", requestId: null, granularity: "session", totalOnly: 500 });
    const other = ev({ host: "main4", agent: "codex", sessionId: "t2", requestId: null, granularity: "session", totalOnly: 7 });
    const r = await dedupe([mirror, other], ["codex|t1"]);
    expect(r.kept).toEqual([other]);
    expect(r.removed).toEqual([mirror]);
  });

  test("same ids under different agents are distinct", async () => {
    const r = await dedupe([ev({ agent: "claude", requestId: "x" }), ev({ agent: "opencode", requestId: "x" })]);
    expect(r.kept.length).toBe(2);
  });
});

describe("priceEvent", () => {
  const price = async (e: UsageEvent) => (await load("usage/price")).priceEvent(e, PRICES);

  test("1h cache writes at the 1h rate, reasoning at the output rate", async () => {
    const r = await price(ev({ input: 100, output: 30, reasoning: 20, cacheRead: 1000, cacheWrite: 200, cacheWrite1h: 50 }));
    // 100*2e-6 = .0002 ; (30+20)*1e-5 = .0005 ; 1000*2e-7 = .0002 ; (200-50)*2.5e-6 = .000375 ; 50*4e-6 = .0002
    expect(r.usd).toBeCloseTo(0.001475, 12);
    expect(r.missingKeys).toEqual([]);
  });

  test("1h write on a model without the 1h key is unpriced, never charged at the 5m rate", async () => {
    const r = await price(ev({ model: "claude-no1h", input: 10, cacheWrite: 100, cacheWrite1h: 100 }));
    expect(r.usd).toBeNull();
    expect(r.missingKeys).toEqual(["cache_creation_input_token_cost_above_1hr"]);
  });

  test("unknown model -> missing 'model'; totalOnly -> missing 'totalOnly'", async () => {
    expect(await price(ev({ model: "mystery-9", input: 1 }))).toEqual({ usd: null, missingKeys: ["model"] });
    const total = await price(ev({ model: "gpt-test", input: null, output: null, cacheRead: null, cacheWrite: null, cacheWrite1h: null, reasoning: null, totalOnly: 9 }));
    expect(total).toEqual({ usd: null, missingKeys: ["totalOnly"] });
  });

  test("loadPrices returns the vendored table with per-token rates", async () => {
    const table = (await load("usage/price")).loadPrices();
    const rows = Object.values(table) as { input_cost_per_token?: number }[];
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.every((r) => typeof r.input_cost_per_token === "number")).toBe(true);
  });
});
