/**
 * RED T1: src/uses/perf-ledger.ts: own tables of the cost pass in the use ledger file (R9, R11, R12).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { PERF_RULES_VERSION, type LoadStep, type ThreadPerf } from "../../src/uses/perf-types";
import { load, retag, sandbox, writeText } from "./fixtures";
import { t } from "./perf-fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = sandbox()));
afterEach(() => done());

const dbPath = () => join(root, "state", "uses.sqlite");
const open = async () => (await load("uses/perf-ledger")).openPerfLedger(dbPath());
const ALL: [string, string] = ["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"];
const unit = (path: string, size = 100, mtimeMs = 5000) => ({ path, size, mtimeMs });
const meta = (sessionId = "s1", agent = "claude") => ({ agent, alias: "main", sessionId, thread: sessionId });

const step = (over: Partial<LoadStep> = {}): LoadStep => ({
  agent: "claude", alias: "main", sessionId: "s1", thread: "s1", request: "r1", ts: t(0), target: "item", kind: "cmd",
  name: "x", route: "tool", waitMs: 1000, share: 1, calls: 1, chars: 400, ctx: 10000, after: 2, ...over,
});
const sum = (lines = 0, chars = 0, carried = 0) => ({ lines, chars, carried });
const perf = (over: Partial<ThreadPerf> = {}): ThreadPerf => ({
  steps: [step()], day: "2026-12-20", requests: 3, listed: true, cmd: sum(10, 100, 200), ref: sum(1, 10, 20), skill: sum(2, 30, 60), ...over,
});

describe("R9 what changed", () => {
  test("R9: known = same path, size, mtime and rules version", async () => {
    let ledger = await open();
    expect(ledger.known(unit("/a"))).toBe(false);
    ledger.commit(unit("/a"), meta(), perf(), ["2026-12-20"]);
    expect(ledger.known(unit("/a"))).toBe(true);
    expect(ledger.known(unit("/a", 101))).toBe(false);
    expect(ledger.known(unit("/a", 100, 5001))).toBe(false);
    expect(ledger.known(unit("/b"))).toBe(false);
    ledger.close();
    expect(retag(dbPath(), PERF_RULES_VERSION, "perf-0")).toBeGreaterThan(0);
    ledger = await open();
    expect(ledger.known(unit("/a"))).toBe(false);
    ledger.close();
  });

  test("R9: a new commit replaces every row of the unit; other units stay", async () => {
    const ledger = await open();
    ledger.commit(unit("/a"), meta(), perf({ steps: [step({ name: "old" })] }), ["2026-12-19"]);
    ledger.commit(unit("/b"), meta("s2"), perf({ steps: [step({ name: "other", sessionId: "s2", thread: "s2" })] }), ["2026-12-20"]);
    ledger.commit(unit("/a", 200), meta(), perf({ steps: [step({ name: "new" })] }), ["2026-12-20"]);
    const got = ledger.window(...ALL);
    expect(got.steps.map((s: LoadStep) => s.name).sort()).toEqual(["new", "other"]);
    expect([...got.active].sort()).toEqual([["claude", "main", "s1", "2026-12-20"], ["claude", "main", "s2", "2026-12-20"]]);
    expect(got.threads.length).toBe(1);
    expect(got.threads[0].threads).toBe(2);
    ledger.close();
  });

  test("R9: rows of a deleted file stay; a step comes back with every field", async () => {
    const file = writeText(join(root, "t.jsonl"), "{}\n");
    let ledger = await open();
    ledger.commit(unit(file), meta(), perf({ steps: [step({ waitMs: null, chars: null, ctx: null, request: null, route: "inline" })] }), ["2026-12-20"]);
    ledger.close();
    unlinkSync(file);
    ledger = await open();
    expect(ledger.window(...ALL).steps).toEqual([step({ waitMs: null, chars: null, ctx: null, request: null, route: "inline" })]);
    ledger.close();
  });
});

describe("window (R12)", () => {
  test("R12: steps by ts, threads and active by day", async () => {
    const ledger = await open();
    const at = (day: string) => `${day}T10:00:00.000Z`;
    for (const [i, day] of ["2026-11-01", "2026-12-20"].entries()) {
      ledger.commit(unit(`/f${i}`), meta(`s${i}`), perf({ day, steps: [step({ sessionId: `s${i}`, thread: `s${i}`, ts: at(day) })] }), [day]);
    }
    const got = ledger.window("2026-12-01T00:00:00.000Z", "2026-12-24T00:00:00.000Z");
    expect(got.steps.map((s: LoadStep) => s.ts)).toEqual([at("2026-12-20")]);
    expect(got.threads.map((r: { day: string }) => r.day)).toEqual(["2026-12-20"]);
    expect(got.active).toEqual([["claude", "main", "s1", "2026-12-20"]]);
    ledger.close();
  });

  test("threads = sums per harness, alias and day; a thread without a day adds nothing", async () => {
    const ledger = await open();
    ledger.commit(unit("/a"), meta("s1"), perf({ steps: [] }), ["2026-12-20"]);
    ledger.commit(unit("/b"), meta("s2"), perf({ steps: [], listed: false, requests: 1, cmd: sum(), ref: sum(), skill: sum() }), ["2026-12-20"]);
    ledger.commit(unit("/c"), meta("s3"), perf({ steps: [], day: null, requests: 0, listed: false, cmd: sum(), ref: sum(), skill: sum() }), []);
    expect(ledger.window(...ALL).threads).toEqual([
      {
        agent: "claude", alias: "main", day: "2026-12-20", threads: 2, listed: 1, requests: 4,
        cmd: sum(10, 100, 200), ref: sum(1, 10, 20), skill: sum(2, 30, 60),
      },
    ]);
    ledger.close();
  });

  test("R10: a unit without a reader gives active days only, each once", async () => {
    const ledger = await open();
    ledger.commit(unit("/pi1"), meta("p1", "pi"), null, ["2026-12-20", "2026-12-21", "2026-12-20"]);
    ledger.commit(unit("/pi2"), meta("p1", "pi"), null, ["2026-12-20"]);
    const got = ledger.window(...ALL);
    expect([got.steps, got.threads]).toEqual([[], []]);
    expect([...got.active].sort()).toEqual([["pi", "main", "p1", "2026-12-20"], ["pi", "main", "p1", "2026-12-21"]]);
    ledger.close();
  });
});

describe("R11 request owners", () => {
  test("R11: the first path that claims an id owns it, also after a reopen", async () => {
    let ledger = await open();
    expect([...ledger.claim("/orig", ["msg_1", "msg_2"])]).toEqual([]);
    expect([...ledger.claim("/copy", ["msg_2", "msg_3"])]).toEqual(["msg_2"]);
    ledger.close();
    ledger = await open();
    expect([...ledger.claim("/orig", ["msg_1", "msg_2"])]).toEqual([]); // its own ids, asked again
    expect([...ledger.claim("/copy", ["msg_1", "msg_2", "msg_3"])].sort()).toEqual(["msg_1", "msg_2"]);
    ledger.close();
  });

  test("R11: in the other read order the other path owns", async () => {
    const ledger = await open();
    expect([...ledger.claim("/copy", ["msg_2", "msg_3"])]).toEqual([]);
    expect([...ledger.claim("/orig", ["msg_1", "msg_2"])]).toEqual(["msg_2"]);
    ledger.close();
  });

  test("R11: codex and hermes ids carry their session, so equal numbers do not meet", async () => {
    const ledger = await open();
    ledger.claim("/a.db#s-a", ["s-a:2"]);
    expect([...ledger.claim("/b.db#s-b", ["s-b:2"])]).toEqual([]);
    ledger.close();
  });
});
