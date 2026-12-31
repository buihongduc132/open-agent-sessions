/**
 * RED T1: src/uses/perf-report.ts `buildPerf` (pure): steps -> loads, prices, lists, shares (R1-R8b, R12, R13).
 * Rates of these tests are invented and round: read 1e-6, write 1e-5 USD per token. tokens = chars / 4.
 */
import { describe, expect, test } from "bun:test";
import type { LoadRow, LoadStep, PerfPayload, PerfReport, ThreadSum } from "../../src/uses/perf-types";
import type { CatalogEntry, ItemKind, SkillsReport, UseEvent, UseRow, UseSource, UsesPayload } from "../../src/uses/types";
import { NOW, WINDOW, load, use } from "./fixtures";
import { t } from "./perf-fixtures";

const RATES = { readUsd: 1e-6, writeUsd: 1e-5 };
const OLD = "2026-09-01T00:00:00.000Z";

const entry = (kind: ItemKind, name: string, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  kind, name, description: "d", family: null, legacy: false, addedAt: OLD, formerNames: [], path: `/nonexistent-oas/${kind}/${name}.md`, ...over,
});
const step = (over: Partial<LoadStep> = {}): LoadStep => ({
  agent: "claude", alias: "main", sessionId: "s1", thread: "s1", request: "r1", ts: t(0), target: "item", kind: "cmd",
  name: "x", route: "tool", waitMs: 1000, share: 1, calls: 1, chars: 400, ctx: 10000, after: 0, ...over,
});
const source = (over: Partial<UseSource> = {}): UseSource => ({
  host: "bhd-main4", source: "claude:main", oldest: "2026-11-01T00:00:00.000Z", typedOldest: null, events: 0, failed: null, ...over,
});
const data = (over: Partial<PerfPayload> = {}): PerfPayload => ({ steps: [], threads: [], active: [], unread: [], ...over });
const pay = (perf: PerfPayload | null | undefined, over: Partial<UsesPayload> = {}): UsesPayload => ({
  host: "bhd-main4", window: WINDOW, events: [], sources: [source()], links: [], perf, ...over,
});
const row = (over: Partial<UseRow> = {}): UseRow => ({
  kind: "cmd", name: "x", host: "bhd-main4", agent: "claude", alias: "main", sessionId: "s1", project: null, thread: null,
  day: "2026-12-20", typed: 0, called: 1, read: 0, last: t(0), counted: true, ...over,
});

interface Opts {
  catalog?: CatalogEntry[];
  rows?: UseRow[];
  text?: Record<string, string>;
}
async function build(payloads: UsesPayload[], opts: Opts = {}): Promise<{ perf: PerfReport | null; active: SkillsReport["active"] }> {
  const catalog = opts.catalog ?? [entry("cmd", "x"), entry("cmd", "y"), entry("skill", "abw")];
  const { buildPerf } = await load("uses/perf-report");
  return buildPerf({
    payloads, catalog, window: WINDOW, rows: opts.rows ?? [], rates: RATES,
    resolve: (e: UseEvent) =>
      catalog.find((c) => (c.name === e.name || c.formerNames.includes(e.name)) && (e.kind === "any" || c.kind === e.kind)),
    text: (c: CatalogEntry) => opts.text?.[c.name] ?? "",
  });
}
const of = async (steps: LoadStep[], opts: Opts = {}): Promise<PerfReport> => (await build([pay(data({ steps }))], opts)).perf!;
const loadsOf = (r: PerfReport, name: string): LoadRow[] => r.loads.filter((l) => l.name === name);
/** The order of `loads` is free. */
const sorted = <T>(rows: T[]): T[] => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const one = (r: PerfReport, name: string): LoadRow => {
  expect(loadsOf(r, name).length).toBe(1);
  return loadsOf(r, name)[0];
};
function usd(got: { [k: string]: number }, want: { [k: string]: number }): void {
  expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
  for (const [k, v] of Object.entries(want)) expect(got[k]).toBeCloseTo(v, 10);
}

describe("a load", () => {
  // request A: x waits 8 s, y waits 9 s, one other call; 100,000 tokens of context; 2 later requests
  const example = [
    step({ name: "x", request: "A", route: "file", waitMs: 8000, share: 1 / 3, chars: 4000, ctx: 100_000, after: 2 }),
    step({ name: "y", request: "A", route: "file", waitMs: 9000, share: 1 / 3, chars: 8000, ctx: 100_000, after: 2 }),
  ];

  test("R3/R4 worked example: wait 9 s each, 4.5 s of it each", async () => {
    const r = await of(example);
    for (const name of ["x", "y"]) {
      const l = one(r, name);
      expect(l.waitMs).toBe(9000); // the longest load call of A
      expect(l.waitShareMs).toBeCloseTo(4500, 6); // 9000 x (1/3) / (2/3)
      expect(l.requests).toBeCloseTo(1 / 3, 10);
      expect(l.calls).toBe(1);
    }
  });

  test("R1: text at the write rate, request context and kept text at the read rate", async () => {
    const r = await of(example);
    const x = one(r, "x");
    expect([x.kind, x.host, x.agent, x.alias, x.sessionId, x.day, x.route, x.tokens, x.searches, x.refs]).toEqual([
      "cmd", "bhd-main4", "claude", "main", "s1", "2026-12-20", "file", 1000, 0, 0,
    ]);
    // text 1000 x 1e-5; requests 100000 x 1/3 x 1e-6; kept 1000 x 2 x 1e-6
    usd(x.usd, { text: 0.01, requests: 0.1 / 3, kept: 0.002 });
    usd(one(r, "y").usd, { text: 0.02, requests: 0.1 / 3, kept: 0.004 });
    expect(r.rates).toEqual({ model: "claude-opus-5-5", readUsd: 1e-6, writeUsd: 1e-5, charsPerToken: 4 });
  });

  test("R1: a harness without context uses the median context of the measured requests", async () => {
    const r = await of([
      step({ request: "a", ctx: 10_000, thread: "t1", sessionId: "t1" }),
      step({ request: "b", ctx: 20_000, thread: "t2", sessionId: "t2" }),
      step({ request: "c", ctx: 90_000, thread: "t3", sessionId: "t3" }),
      step({ name: "y", agent: "hermes", sessionId: "h1", thread: "h1", request: "h1:2", ctx: null }),
    ]);
    expect(r.ctxTokens).toBe(20_000);
    expect(one(r, "y").usd.requests).toBeCloseTo(0.02, 10); // 20000 x 1 x 1e-6
  });

  test("R3: further reads within 10 minutes of the last step are the same load", async () => {
    const at = (s: number, request: string) => step({ ts: t(s), request });
    const r = await of([at(1201, "C"), at(0, "A"), at(600, "B")]); // unordered; 600 = SAME_LOAD_MS, 601 is over
    expect(sorted(loadsOf(r, "x").map((l) => [l.calls, l.requests, l.tokens, l.waitMs, l.waitShareMs]))).toEqual([
      [1, 1, 100, 1000, 1000],
      [2, 2, 200, 2000, 2000],
    ]);
  });

  test("R3: threads are apart, also in one session", async () => {
    const r = await of([step({ thread: "s1", request: "A" }), step({ thread: "agent-a1", request: "B" })]);
    expect(loadsOf(r, "x").length).toBe(2);
  });

  test("R4: one request without a measured wait -> wait and part both null", async () => {
    const x = one(await of([step({ request: "A" }), step({ request: "B", ts: t(5), waitMs: null })]), "x");
    expect([x.waitMs, x.waitShareMs, x.calls]).toEqual([null, null, 2]);
  });

  test("R6: a former name counts for the item; an unknown name is no load, it is loose", async () => {
    const r = await of([step({ name: "old-x" }), step({ name: "new-x", request: "B", ts: t(9) }), step({ name: "ghost", request: "G", ts: t(20) })], {
      catalog: [entry("cmd", "new-x", { formerNames: ["old-x"] })],
    });
    expect(r.loads.map((l) => [l.name, l.calls])).toEqual([["new-x", 2]]);
    expect(r.loose.tokens).toBe(100); // 400 chars of `ghost`
  });

  test("R7: a load that the use counts drop as maintenance stays in the cost", async () => {
    const events = [use({ name: "x", how: "read", ts: t(0) }), use({ name: "x", how: "edit", ts: t(60) })];
    const r = (await build([pay(data({ steps: [step({ route: "file" })] }), { events })], { rows: [] })).perf!;
    expect(one(r, "x").tokens).toBe(100);
  });

  test("R13: the read of the saved output belongs to that load", async () => {
    const x = one(await of([step({ request: "A", chars: 2000 }), step({ request: "B", ts: t(3), route: "file", chars: 8000 })]), "x");
    expect([x.tokens, x.calls, x.route]).toEqual([2500, 2, "tool"]); // route of the first item step
  });
});

describe("R5 inline text", () => {
  const inline = step({ route: "inline", request: null, waitMs: null, share: 0, calls: 0, chars: 2000, ctx: null, after: 4 });

  test("R5: no wait, call or request; text and kept price", async () => {
    const x = one(await of([inline]), "x");
    expect([x.route, x.waitMs, x.waitShareMs, x.calls, x.requests, x.tokens]).toEqual(["inline", null, null, 0, 0, 500]);
    usd(x.usd, { text: 0.005, requests: 0, kept: 0.002 }); // 500 x 1e-5; 500 x 4 x 1e-6
  });

  test("R5: inline then a tool call of the same item -> 2 loads; the inline one does not lower time or calls", async () => {
    const r = await of([inline, step({ ts: t(5), route: "file", request: "A" })]);
    expect(sorted(loadsOf(r, "x").map((l) => [l.route, l.calls, l.waitMs, l.tokens]))).toEqual([
      ["file", 1, 1000, 100],
      ["inline", 0, null, 500],
    ]);
  });

  const TIPS = "abw/references/tips.md";
  const GATE = "_references/gate/a.md";
  const catalog = [entry("skill", "abw"), entry("cmd", "gate")];
  /** Typed text of an item, a tool call of it, and a file behind it, per kind. */
  const typed = (kind: "cmd" | "skill", s: number) => ({ ...inline, kind, name: kind === "cmd" ? "gate" : "abw", ts: t(s) });
  const called = (kind: "cmd" | "skill", s: number) =>
    step({ kind, name: kind === "cmd" ? "gate" : "abw", ts: t(s), request: `I${s}` });
  const file = (kind: "cmd" | "skill", s: number) =>
    step({ target: "ref", kind, name: kind === "cmd" ? GATE : TIPS, ts: t(s), request: `R${s}`, route: "file", chars: 800 });
  const shapes = (r: PerfReport) => sorted(r.loads.map((l) => [l.route, l.calls, l.requests, l.refs, l.waitMs, l.tokens]));
  const UNTOUCHED = ["inline", 0, 0, 0, null, 500];

  for (const kind of ["skill", "cmd"] as const) {
    test(`R5: a ${kind} file read after typed text only does not join it; it opens a "file" load of the item`, async () => {
      const r = await of([typed(kind, 0), file(kind, 5)], { catalog });
      expect(shapes(r)).toEqual(sorted([UNTOUCHED, ["file", 1, 1, 1, 1000, 200]]));
      expect(r.loads.map((l) => [l.kind, l.name])).toEqual([0, 1].map(() => [kind, kind === "cmd" ? "gate" : "abw"]));
      expect([r.loose.refs, r.loose.tokens]).toEqual([0, 0]);
    });

    test(`R5: a ${kind} file read after typed text belongs to the latest load that needed a tool call`, async () => {
      const r = await of([called(kind, 0), called(kind, 700), typed(kind, 710), file(kind, 720)], { catalog });
      expect(shapes(r)).toEqual(sorted([
        UNTOUCHED,
        ["tool", 1, 1, 0, 1000, 100],
        ["tool", 2, 2, 1, 2000, 300], // the load of t(700): 100 + 800 / 4
      ]));
    });
  }

  test("R5: a search before typed text does not join it; it goes to the next load of a tool call", async () => {
    const search = step({ target: "search", name: "", request: "S", ts: t(0) });
    const alone = await of([search, typed("cmd", 5)], { catalog });
    expect(alone.loads.map((l) => [l.route, l.searches, l.calls, l.requests, l.waitMs, l.tokens])).toEqual([
      ["inline", 0, 0, 0, null, 500],
    ]);
    expect(alone.loose.searches).toBe(1);
    const next = await of([search, typed("cmd", 5), called("cmd", 10)], { catalog });
    expect(sorted(next.loads.map((l) => [l.route, l.searches, l.calls]))).toEqual([["inline", 0, 0], ["tool", 1, 2]]);
    expect(next.loose.searches).toBe(0);
  });
});

describe("R3 searches", () => {
  const found = (s: number, over: Partial<LoadStep> = {}) =>
    step({ target: "search", name: "", request: "S", ts: t(s), waitMs: 2000, chars: 400, ...over });
  const got = (s: number, over: Partial<LoadStep> = {}) => step({ request: "I", ts: t(s), waitMs: 3000, chars: 4000, ...over });

  test("R3: a search goes to the next item load that starts within 120 s", async () => {
    const x = one(await of([found(0), got(120)]), "x");
    expect([x.searches, x.calls, x.requests, x.waitMs, x.waitShareMs, x.tokens]).toEqual([1, 2, 2, 5000, 5000, 1100]);
  });

  test("R3: after 121 s the search is loose, with its own price", async () => {
    const r = await of([found(0, { ctx: 10_000, after: 1 }), got(121)]);
    expect([one(r, "x").searches, one(r, "x").tokens]).toEqual([0, 1000]);
    expect([r.loose.searches, r.loose.refs, r.loose.tokens]).toEqual([1, 0, 100]);
    expect(r.loose.usd).toBeCloseTo(0.0111, 10); // text 100x1e-5 + request 10000x1e-6 + kept 100x1x1e-6
  });

  test("R3: only the next item load gets the search; another thread does not", async () => {
    const r = await of([found(0), got(10, { name: "x" }), got(20, { name: "y", request: "J" })]);
    expect([one(r, "x").searches, one(r, "y").searches]).toEqual([1, 0]);
    const other = await of([found(0), got(10, { thread: "agent-a1" })]);
    expect([one(other, "x").searches, other.loose.searches]).toEqual([0, 1]);
  });
});

describe("R3 refs", () => {
  const FILE = "_references/plan/_gotcha-code.md";
  const ref = (s: number, name = FILE, over: Partial<LoadStep> = {}) =>
    step({ target: "ref", name, ts: t(s), request: `R${s}`, route: "file", ...over });
  const item = (s: number, name: string, over: Partial<LoadStep> = {}) => step({ name, ts: t(s), request: `I${s}`, ...over });
  const cmds = (...names: string[]) => names.map((n) => entry("cmd", n));
  const refs = (r: PerfReport) => Object.fromEntries(r.loads.map((l) => [l.name, l.refs]));

  test("R3: a ref of a skill goes to the last load of that skill, however late", async () => {
    const skill = (s: number) => item(s, "abw", { kind: "skill" });
    const r = await of([skill(0), skill(700), ref(2500, "abw/references/tips.md", { kind: "skill", chars: 800 })]);
    expect(sorted(loadsOf(r, "abw").map((l) => [l.refs, l.calls, l.tokens]))).toEqual([
      [0, 1, 100],
      [1, 2, 300], // 100 + 800 / 4
    ]);
    const lone = await of([ref(0, "abw/references/tips.md", { kind: "skill" })]);
    expect([lone.loads.length, lone.loose.refs]).toEqual([0, 1]);
  });

  test("R3: (1) the load whose item names the file wins over a later one that names the folder", async () => {
    const r = await of([item(0, "a"), item(1, "b"), ref(2)], {
      catalog: cmds("a", "b"),
      text: { a: `Read ${FILE} first.`, b: "Files live in _references/plan/ here." },
    });
    expect(refs(r)).toEqual({ a: 1, b: 0 });
  });

  test("R3: (1) the latest earlier load among those that name the file", async () => {
    const r = await of([item(0, "a"), item(1, "b"), ref(2), item(3, "c")], {
      catalog: cmds("a", "b", "c"),
      text: { a: `see ${FILE}`, b: `see ${FILE}`, c: `see ${FILE}` },
    });
    expect(refs(r)).toEqual({ a: 0, b: 1, c: 0 });
  });

  test("R3: (2) the folder named in the text wins over a later family name", async () => {
    const r = await of([item(0, "a"), item(1, "plan-context"), ref(2)], {
      catalog: cmds("a", "plan-context"),
      text: { a: "Gotchas are in `_references/plan/`." },
    });
    expect(refs(r)).toEqual({ a: 1, "plan-context": 0 });
  });

  test("R3: (3) the folder is the family or the name prefix of the item", async () => {
    const prefix = await of([item(0, "escalate-context"), item(1, "escalation-x"), ref(2, "_references/escalate/a.md")], {
      catalog: cmds("escalate-context", "escalation-x"),
    });
    expect(refs(prefix)).toEqual({ "escalate-context": 1, "escalation-x": 0 });
    const family = await of([item(0, "check"), ref(2, "_script/gate/run.py")], {
      catalog: [entry("cmd", "check", { family: "gate" })],
    });
    expect(refs(family)).toEqual({ check: 1 });
    const exact = await of([item(0, "gate"), ref(2, "_references/gate/a.md")], { catalog: cmds("gate") });
    expect(refs(exact)).toEqual({ gate: 1 });
  });

  test("R3: no match, or a load only later -> loose", async () => {
    const r = await of([ref(0, "_references/gate/a.md"), item(1, "gate"), item(2, "other"), ref(3, "_references/none/a.md")], {
      catalog: cmds("gate", "other"),
    });
    expect(refs(r)).toEqual({ gate: 0, other: 0 });
    expect([r.loose.refs, r.loose.tokens]).toEqual([2, 200]);
  });
});

describe("R2 lists", () => {
  const sum = (lines = 0, chars = 0, carried = 0) => ({ lines, chars, carried });
  const threads = (over: Partial<ThreadSum>): ThreadSum => ({
    agent: "claude", alias: "main", day: "2026-12-20", threads: 1, listed: 1, requests: 1, cmd: sum(), ref: sum(), skill: sum(), ...over,
  });

  test("R2: per thread, and sent text at the write rate, carried text at the read rate", async () => {
    const r = (await build([pay(data({ threads: [
      threads({ threads: 3, listed: 3, requests: 9, cmd: sum(300, 12_000, 48_000) }),
      threads({ day: "2026-12-21", alias: "other", cmd: sum(100, 4000, 0) }),
    ] }))])).perf!;
    const cmd = r.lists.find((l) => l.group === "cmd" && l.agent === "claude")!;
    // 4 threads, 400 lines, 16000 chars = 4000 tokens, carried 48000 chars = 12000 tokens
    expect([cmd.host, cmd.threads, cmd.listed, cmd.requests, cmd.linesPerThread, cmd.tokensPerThread]).toEqual([
      "bhd-main4", 4, 4, 10, 100, 1000,
    ]);
    usd(cmd.usd, { text: 0.04, kept: 0.012 });
  });

  test("R2: a thread without a list counts in the mean", async () => {
    const r = (await build([pay(data({ threads: [threads({ threads: 4, listed: 2, skill: sum(80, 8000, 0) })] }))])).perf!;
    const skill = r.lists.find((l) => l.group === "skill")!;
    expect([skill.threads, skill.listed, skill.linesPerThread, skill.tokensPerThread]).toEqual([4, 2, 20, 500]);
  });
});

const counts = (active: SkillsReport["active"], host = "bhd-main4", agent = "claude") =>
  Object.fromEntries(active.filter((a) => a.host === host && a.agent === agent).map((a) => [a.day ?? "all", a.sessions]));

describe("R8 all sessions", () => {
  const event = (sessionId: string, day: string, over: Partial<UseEvent> = {}) => use({ sessionId, ts: `${day}T10:00:00.000Z`, ...over });

  test("R8: union of the cost pass and the sessions of the use events, per day and distinct", async () => {
    const perf = data({ active: [["claude", "main", "s1", "2026-12-20"], ["claude", "main", "s2", "2026-12-20"], ["claude", "main", "s1", "2026-12-21"]] });
    const events = [event("s1", "2026-12-20"), event("s3", "2026-12-20")];
    const { active } = await build([pay(perf, { events })]);
    expect(counts(active)).toEqual({ "2026-12-20": 3, "2026-12-21": 1, all: 3 });
  });

  test("R8: days before the proven evidence of a store leave both numbers", async () => {
    const perf = data({ active: [["claude", "main", "early", "2026-12-05"], ["claude", "main", "late", "2026-12-12"], ["codex", "main", "c1", "2026-12-05"]] });
    const rows = [row({ sessionId: "early", day: "2026-12-05" }), row({ sessionId: "late", day: "2026-12-12" })];
    const sources = [source({ oldest: "2026-12-10T00:00:00.000Z" }), source({ source: "codex:main", oldest: OLD })];
    const events = [event("early2", "2026-12-06"), event("late", "2026-12-12")];
    const out = await build([pay(perf, { sources, events })], { rows });
    expect(rows.map((r) => r.counted)).toEqual([false, true]);
    expect(counts(out.active)).toEqual({ "2026-12-12": 1, all: 1 });
    expect(counts(out.active, "bhd-main4", "codex")).toEqual({ "2026-12-05": 1, all: 1 });
    expect(out.perf!.leftOut.map((l) => [l.host, l.agent, l.alias, l.from.slice(0, 10), l.sessions])).toEqual([
      ["bhd-main4", "claude", "main", "2026-12-10", 2], // early, early2
    ]);
  });

  test("R8: a new store with one use does not shorten another store", async () => {
    const perf = data({ active: [["claude", "main", "s1", "2026-12-01"], ["claude", "main", "s2", "2026-12-12"]] });
    const rows = [row({ sessionId: "s1", day: "2026-12-01" }), row({ alias: "new", sessionId: "n1", day: "2026-12-23" })];
    const sources = [source(), source({ source: "claude:new", oldest: "2026-12-23T00:00:00.000Z" })];
    const events = [event("n1", "2026-12-23", { alias: "new" })];
    const out = await build([pay(perf, { sources, events })], { rows });
    expect(rows.map((r) => r.counted)).toEqual([true, true]);
    expect(counts(out.active)).toEqual({ "2026-12-01": 1, "2026-12-12": 1, "2026-12-23": 1, all: 3 });
  });

  test("R8b: a machine without perf data: rows not counted, no number of all sessions, named missing", async () => {
    for (const perf of [undefined, null]) {
      const rows = [row(), row({ host: "bhd-main2", sessionId: "p1" })];
      const peer = pay(perf, { host: "bhd-main2", sources: [source({ host: "bhd-main2" })], events: [event("p1", "2026-12-20", { host: "bhd-main2" })] });
      const out = await build([pay(data({ active: [["claude", "main", "s1", "2026-12-20"]] })), peer], { rows });
      expect(rows.map((r) => r.counted)).toEqual([true, false]);
      expect(out.perf!.missing).toEqual(["bhd-main2"]);
      expect(counts(out.active, "bhd-main2")).toEqual({});
      expect(counts(out.active)).toEqual({ "2026-12-20": 1, all: 1 });
    }
  });

  test("R8b: no machine with cost data -> perf null", async () => {
    const rows = [row()];
    const out = await build([pay(null)], { rows });
    expect([out.perf, out.active, rows[0].counted]).toEqual([null, [], false]);
  });
});

describe("R12 window", () => {
  test("R12: steps, threads and active days outside the window are left out", async () => {
    const sum = { lines: 1, chars: 400, carried: 0 };
    const thread = (day: string): ThreadSum => ({ agent: "claude", alias: "main", day, threads: 1, listed: 1, requests: 1, cmd: sum, ref: sum, skill: sum });
    const out = await build([pay(data({
      steps: [step({ ts: "2026-10-01T10:00:00.000Z", thread: "old", sessionId: "old", request: "o" }), step()],
      threads: [thread("2026-10-01"), thread("2026-12-20")],
      active: [["claude", "main", "old", "2026-10-01"], ["claude", "main", "s1", "2026-12-20"]],
    }))]);
    expect(out.perf!.loads.map((l) => l.sessionId)).toEqual(["s1"]);
    expect(out.perf!.lists.find((l) => l.group === "cmd")!.threads).toBe(1);
    expect(counts(out.active)).toEqual({ "2026-12-20": 1, all: 1 });
  });
});

describe("what was not read", () => {
  test("unmeasured = harnesses with uses and without a reader; unread names harness and host", async () => {
    const events = ["antigravity", "zcode", "claude", "codex", "hermes"].map((agent) => use({ agent, sessionId: agent, ts: t(0) }));
    const r = (await build([pay(data({ unread: ["pi:main"] }), { events })])).perf!;
    expect([...r.unmeasured].sort()).toEqual(["antigravity", "zcode"]);
    expect(r.unread).toEqual(["pi on bhd-main4"]);
    expect(r.missing).toEqual([]);
  });

  const stores = ["claude:main", "claude:work", "claude:old", "codex:main"].map((name) => source({ source: name }));
  const unreadOf = async (...unread: string[]) =>
    (await build([pay(data({ unread }), { sources: stores })])).perf!.unread;

  test("a harness with some stores unread: the line names how many of its stores", async () => {
    expect(await unreadOf("claude:work")).toEqual(["claude on bhd-main4 (1 of 3 stores)"]);
    expect(await unreadOf("claude:work", "claude:old")).toEqual(["claude on bhd-main4 (2 of 3 stores)"]);
  });

  test("a harness with all stores unread is named once, without a number", async () => {
    expect(await unreadOf("claude:main", "claude:work", "claude:old", "codex:main")).toEqual([
      "claude on bhd-main4", "codex on bhd-main4",
    ]);
  });

  test("the number of stores is counted per machine", async () => {
    const peer = pay(data({ unread: ["claude:main"] }), {
      host: "bhd-main2", sources: [source({ host: "bhd-main2" })],
    });
    const r = (await build([pay(data({ unread: ["claude:work"] }), { sources: stores }), peer])).perf!;
    expect(r.unread).toEqual(["claude on bhd-main2", "claude on bhd-main4 (1 of 3 stores)"]);
  });
});

describe("in the use report", () => {
  test("R1: buildSkillsReport adds perf at the claude-opus-5-5 rates, active, and `counted` on the rows", async () => {
    const { buildSkillsReport } = await load("uses/report");
    const payload = pay(data({ steps: [step()], active: [["claude", "main", "s1", "2026-12-20"]] }), {
      events: [use({ name: "x", sessionId: "s1", ts: t(0) })],
    });
    const report: SkillsReport = buildSkillsReport({
      payloads: [payload], offline: [], catalog: [entry("cmd", "x")], window: WINDOW, generatedAt: NOW.toISOString(),
    });
    // vendored table, claude-opus-5-5: cache read 2e-7, cache write 5e-6 USD per token
    expect(report.perf!.rates).toEqual({ model: "claude-opus-5-5", readUsd: 2e-7, writeUsd: 5e-6, charsPerToken: 4 });
    expect(report.perf!.loads.map((l) => [l.name, l.tokens])).toEqual([["x", 100]]);
    expect(report.perf!.loads[0].usd.text).toBeCloseTo(0.0005, 10); // 100 x 5e-6
    expect(counts(report.active)).toEqual({ "2026-12-20": 1, all: 1 });
    expect(report.rows.map((r) => r.counted)).toEqual([true]);
  });
});
