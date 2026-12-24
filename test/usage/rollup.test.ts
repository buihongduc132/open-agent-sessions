/**
 * RED: pure aggregate + reconcile (R1-R8). Module: src/usage/rollup.ts. Payloads are hand-built.
 *
 * Kept events (tokens = in+out+cacheRead+cacheWrite+reasoning):
 *   c1   main2 claude  sess-c1  100+30+1000+200+20 = 1350   est 0.001475
 *   c2   main2 claude  sess-c1  10+40              = 50     est 0.00042
 *   n1h  main4 claude  sess-c2  10+5+0+100+0       = 115    unpriced (no 1h key)
 *   o1   main4 opencode sess-oc1 100+20+30+10+5    = 165    measured 0.5
 *   o2   main4 opencode sess-oc1 50+10             = 60     unpriced (unknown model)
 *   h    main4 hermes  h1       100+50+40+10+30    = 230    measured 0.12 (session-level)
 *   p    main2 pi      pi-s1    10+5               = 15     measured 0.02 (no project)
 *   total 1985
 * Removed: main4 mirror of c1, c2 (1400); hermes h-old (14, out of window); h-undated (8).
 */
import { describe, expect, test } from "bun:test";
import type { UsageAxis, UsageEvent, UsageReport } from "../../src/usage/types";
import { BOARD, IN, OUT, PRICES, WINDOW, amt, ev, expectAmount, load, payload, src } from "./fixtures";

const c1 = (host: string) =>
  ev({ host, sessionId: "sess-c1", requestId: "msg_1", input: 100, output: 30, reasoning: 20, cacheRead: 1000, cacheWrite: 200, cacheWrite1h: 50 });
const c2 = (host: string) => ev({ host, sessionId: "sess-c1", requestId: "msg_2", input: 10, output: 40 });
const n1h = ev({ host: "main4", sessionId: "sess-c2", requestId: "msg_3", model: "claude-no1h", input: 10, output: 5, cacheWrite: 100, cacheWrite1h: 100 });
const oc = { host: "main4", agent: "opencode", sessionId: "sess-oc1", project: "proj-beta" };
const o1 = ev({ ...oc, requestId: "m1", provider: "anthropic", input: 100, output: 20, cacheRead: 30, cacheWrite: 10, reasoning: 5, measuredUsd: 0.5 });
const o2 = ev({ ...oc, requestId: "m2", provider: "acme", model: "mystery-9", input: 50, output: 10 });
const hb = { host: "main4", agent: "hermes", alias: "default", requestId: null, granularity: "session" as const, provider: "openai", model: "gpt-test", project: "proj-delta" };
const h = ev({ ...hb, sessionId: "h1", input: 100, output: 50, cacheRead: 40, cacheWrite: 10, reasoning: 30, measuredUsd: 0.12 });
const hOld = ev({ ...hb, sessionId: "h-old", ts: OUT, input: 14 });
const hUndated = ev({ ...hb, sessionId: "h-undated", ts: null, input: 8 });
const p = ev({ agent: "pi", alias: "pi", sessionId: "pi-s1", requestId: "resp_1", provider: "openai", model: "gpt-test", project: null, input: 10, output: 5, measuredUsd: 0.02 });

const quota = {
  host: "main2", path: "/q.json", capturedAt: IN, unavailable: { Gemini: 18 },
  windows: [{ host: "main2", provider: "Claude", source: "claude-cli", group: null, account: "acct-1", window: "5h", leftPct: 40, resetAt: IN, observedAt: IN, stale: false }],
};

const claudeSrc = { raw: amt(4, 4030), superseded: amt(2, 2630), shipped: amt(2, 1400) };

function payloads() {
  return [
    payload("main2", {
      events: [c1("main2"), c2("main2"), p],
      links: [["sess-c1", "C1:111.1"]],
      ledgerFiles: 1,
      quota,
      requestSessions: ["claude|sess-c1", "pi|pi-s1"],
      sources: [
        src("main2", "claude:main", claudeSrc),
        src("main2", "pi:pi", { raw: amt(2, 20, 0.02), undated: amt(1, 5), shipped: amt(1, 15, 0.02) }),
      ],
    }),
    payload("main4", {
      events: [c1("main4"), c2("main4"), n1h, o1, o2, h, hOld, hUndated],
      links: [["sess-oc1", "C2:222.2"]],
      ledgerFiles: 1,
      requestSessions: ["claude|sess-c1", "claude|sess-c2", "opencode|sess-oc1"],
      sources: [
        src("main4", "claude:main", { raw: amt(5, 4145), superseded: amt(2, 2630), shipped: amt(3, 1515) }),
        src("main4", "opencode:main", { raw: amt(3, 227, 0.75), outOfWindow: amt(1, 2, 0.25), shipped: amt(2, 225, 0.5) }),
        src("main4", "hermes:default", { raw: amt(3, 252, 0.12), shipped: amt(3, 252, 0.12) }),
        src("main4", "codex:main", { failed: "unable to open database" }),
      ],
    }),
  ];
}

async function build(groupBy: UsageAxis[] = ["project"], over: Record<string, unknown> = {}): Promise<UsageReport> {
  return (await load("usage/rollup")).buildUsageReport({
    payloads: payloads(),
    offline: [{ name: "pad1", error: "ssh: connect timeout" }],
    groupBy,
    window: WINDOW,
    board: BOARD,
    boardPath: "/b.json",
    prices: PRICES,
    generatedAt: IN,
    ...over,
  });
}

const totalsBy = (r: UsageReport, axis: UsageAxis) =>
  Object.fromEntries(r.groups.map((g) => [g.key[axis], g.tokens.total]));

describe("buildUsageReport totals", () => {
  test("token kinds stay separate; session-level tokens flagged", async () => {
    const r = await build();
    expect(r.totals.tokens).toEqual({
      input: 380, // 100+10+10+100+50+100+10
      output: 160, // 30+40+5+20+10+50+5
      cacheRead: 1070, // 1000+30+40
      cacheWrite: 320, // 200+100+10+10
      reasoning: 55, // 20+5+30
      totalOnly: 0,
      total: 1985,
      sessionLevel: 230, // h
    });
    expect(r.totals.events).toBe(7);
    expect(r.totals.sessions).toBe(5); // sess-c1, sess-c2, sess-oc1, h1, pi-s1
    expect(r.totals.key).toEqual({});
    expect(r.window).toEqual(WINDOW);
    expect(r.generatedAt).toBe(IN);
    expect(r.groupBy).toEqual(["project"]);
  });

  test("measured never added to estimated; unpriced kept visible", async () => {
    const cost = (await build()).totals.cost;
    expect(cost.measuredUsd).toBeCloseTo(0.64, 9); // .5+.12+.02
    expect(cost.estimatedUsd).toBeCloseTo(0.001895, 12); // c1 .001475 + c2 .00042
    expect(cost.unpricedTokens).toBe(175); // 115+60
    expect(cost.unpricedEvents).toBe(2);
  });

  test("missingRates lists the unknown model and the missing 1h key", async () => {
    const m = (await build()).missingRates;
    expect(m.length).toBe(2);
    expect(m).toContainEqual({ provider: "anthropic", model: "claude-no1h", missingKeys: ["cache_creation_input_token_cost_above_1hr"], tokens: 115, events: 1 });
    expect(m).toContainEqual({ provider: "acme", model: "mystery-9", missingKeys: ["model"], tokens: 60, events: 1 });
  });
});

describe("buildUsageReport group-by", () => {
  test("host", async () => {
    // main2 1350+50+15 ; main4 115+165+60+230
    expect(totalsBy(await build(["host"]), "host")).toEqual({ main2: 1415, main4: 570 });
  });
  test("provider (claude defaults to anthropic)", async () => {
    // anthropic 1350+50+115+165 ; openai 230+15
    expect(totalsBy(await build(["provider"]), "provider")).toEqual({ anthropic: 1680, acme: 60, openai: 245 });
  });
  test("model", async () => {
    // claude-test 1350+50+165 ; gpt-test 230+15
    expect(totalsBy(await build(["model"]), "model")).toEqual({ "claude-test": 1565, "claude-no1h": 115, "mystery-9": 60, "gpt-test": 245 });
  });
  test("project, with unattributed row preserved", async () => {
    const r = await build(["project"]);
    expect(totalsBy(r, "project")).toEqual({ "proj-alpha": 1515, "proj-beta": 225, "proj-delta": 230, unattributed: 15 });
    expect(r.unattributed.project).toBe(15);
  });
  test("ticket: board number, thread key without board entry, unattributed without link", async () => {
    const r = await build(["ticket"]);
    // BHD-7 = c1+c2 ; C2:222.2 = o1+o2 ; rest 115+230+15
    expect(totalsBy(r, "ticket")).toEqual({ "BHD-7": 1400, "C2:222.2": 225, unattributed: 360 });
    expect(r.unattributed.ticket).toBe(360);
  });
  test("topic", async () => {
    const r = await build(["topic"]);
    expect(totalsBy(r, "topic")).toEqual({ "topic:alpha": 1400, unattributed: 585 }); // 225+360
    expect(r.unattributed.topic).toBe(585);
  });
  test("three axes give composite keys whose totals still add up", async () => {
    const r = await build(["host", "provider", "model"]);
    expect(r.groups.find((g) => g.key.host === "main4" && g.key.model === "claude-test")).toMatchObject({
      key: { host: "main4", provider: "anthropic", model: "claude-test" },
      events: 1,
      sessions: 1,
    });
    expect(r.groups.reduce((n, g) => n + g.tokens.total, 0)).toBe(1985);
  });
});

describe("buildUsageReport reconcile", () => {
  const find = (r: UsageReport, host: string, source: string) => r.reconcile.sources.find((s) => s.host === host && s.source === source)!;

  test("identity per source: events, tokens, measuredUsd", async () => {
    const r = await build();
    for (const s of r.reconcile.sources) {
      const parts = [s.superseded, s.outOfWindow, s.undated, s.duplicates, s.rollupOutOfWindow, s.rollupUndated, s.kept];
      for (const k of ["events", "tokens", "measuredUsd"] as const) {
        expect(parts.reduce((n, a) => n + a[k], 0)).toBeCloseTo(s.raw[k], 6);
      }
      expect(s.ok).toBe(true);
    }
    expectAmount(expect, find(r, "main2", "claude:main").kept, amt(2, 1400));
    expectAmount(expect, find(r, "main4", "claude:main").duplicates, amt(2, 1400)); // mirrored session
    expectAmount(expect, find(r, "main4", "claude:main").kept, amt(1, 115));
    expectAmount(expect, find(r, "main4", "opencode:main").outOfWindow, amt(1, 2, 0.25));
    expectAmount(expect, find(r, "main4", "hermes:default").rollupOutOfWindow, amt(1, 14));
    expectAmount(expect, find(r, "main4", "hermes:default").rollupUndated, amt(1, 8));
    expectAmount(expect, find(r, "main4", "hermes:default").kept, amt(1, 230, 0.12));
    expectAmount(expect, find(r, "main2", "pi:pi").undated, amt(1, 5));
  });

  test("overall identity, failed source and offline host make it incomplete", async () => {
    const { reconcile, hosts } = await build();
    expectAmount(expect, reconcile.raw, amt(17, 8674, 0.89)); // 4030+4145+227+252+20 ; .75+.12+.02
    expectAmount(expect, reconcile.kept, amt(7, 1985, 0.64));
    expect(reconcile.groupTokens).toBe(1985);
    expect(reconcile.ok).toBe(true);
    expect(reconcile.complete).toBe(false);
    expect([...reconcile.failedSources].sort()).toEqual(["main4/codex:main", "pad1"]);
    expect(hosts).toContainEqual({ name: "main2", state: "live" });
    expect(hosts).toContainEqual({ name: "pad1", state: "offline", error: "ssh: connect timeout" });
  });

  test("complete=true when every source and host is fine", async () => {
    const r = await build(["project"], { payloads: [payloads()[0]], offline: [] });
    expect(r.reconcile.ok).toBe(true);
    expect(r.reconcile.complete).toBe(true);
  });

  test("ok=false when a payload lost events that the source counted", async () => {
    const lossy = payloads()[0];
    lossy.events = lossy.events.filter((e: UsageEvent) => e.requestId !== "msg_2");
    const r = await build(["project"], { payloads: [lossy], offline: [] });
    expect(find(r, "main2", "claude:main").ok).toBe(false);
    expect(r.reconcile.ok).toBe(false);
  });

  test("attribution block and quota unavailable hosts", async () => {
    const r = await build();
    expect(r.attribution).toEqual({ ledgerLinks: 2, ledgerFiles: 2, boardPath: "/b.json", boardCapturedAt: BOARD.capturedAt, boardAvailable: true });
    expect(r.quota.snapshots).toEqual([quota]);
    expect(r.quota.unavailableHosts).toContain("main4");
    expect(r.quota.unavailableHosts).not.toContain("main2");
    const none = await build(["ticket"], { board: null });
    expect(none.attribution).toMatchObject({ boardAvailable: false, boardCapturedAt: null });
  });
});
