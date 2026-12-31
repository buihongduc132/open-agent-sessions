/**
 * RED T1: src/uses/perf-hermes.ts `openHermesSession`: rows of `messages` of one session -> facts.
 * `timestamp` is in seconds; a tool row answers the call with its `tool_call_id`.
 */
import { describe, expect, test } from "bun:test";
import { LEAK, cmdPath, load, markerBlock } from "./fixtures";
import { readThread, store, t } from "./perf-fixtures";

const SID = "20261220_100000_abc123";
const PROMPT = "You help.\n<available_skills>\n  devops: Infra\n    - nomad: Run jobs\n    - consul: Find services\n</available_skills>\nEnd.";

let next = 0;
const row = (s: number, role: string, over: Record<string, unknown> = {}) => ({
  id: ++next, role, content: null, tool_calls: null, tool_call_id: null, timestamp: Date.parse(t(s)) / 1000, ...over,
});
const fnCall = (id: string, name: string, args: unknown) => ({
  id, call_id: id, type: "function", function: { name, arguments: JSON.stringify(args) },
});

async function run(rows: unknown[], systemPrompt: string | null = PROMPT, sid = SID) {
  const { openHermesSession } = await load("uses/perf-hermes");
  return readThread(openHermesSession(store("hermes", "hermes-coder"), { id: sid, system_prompt: systemPrompt }), rows);
}

/** ids 1..6: user, call, result, call, result, answer. */
function session() {
  next = 0;
  return [
    row(0, "user", { content: LEAK }),
    row(4, "assistant", { tool_calls: JSON.stringify([fnCall("call_1", "skill_view", { name: "debugging" })]) }),
    row(5, "tool", { content: "d".repeat(1000), tool_call_id: "call_1" }),
    row(8, "assistant", { tool_calls: JSON.stringify([fnCall("call_2", "terminal", { command: `cat ${cmdPath("spb-plan")}` })]) }),
    row(9, "tool", { content: "e".repeat(400), tool_call_id: "call_2" }),
    row(12, "assistant", { content: LEAK }),
  ];
}

describe("one session", () => {
  test("requests = assistant rows, id `<session>:<message id>`; no context per request", async () => {
    const { perf, meta } = await run(session());
    expect([meta.agent, meta.alias, meta.sessionId, meta.thread]).toEqual(["hermes", "hermes-coder", SID, SID]);
    expect(perf.requests).toBe(3);
    expect(perf.steps.map((s) => [s.name, s.kind, s.route, s.request, s.ts, s.waitMs, s.chars, s.ctx, s.after])).toEqual([
      ["debugging", "any", "tool", `${SID}:2`, t(0), 5000, 1000, null, 1], // t(5) - t(0); row 6 sends it again
      ["spb-plan", "cmd", "file", `${SID}:4`, t(5), 4000, 400, null, 0], // t(9) - t(5)
    ]);
    expect(JSON.stringify(perf)).not.toContain("SECRET");
  });

  test("R14: the system prompt is the list of the session", async () => {
    const { hermesList } = await load("uses/perf-lists");
    const want = hermesList(PROMPT).skill;
    const { perf } = await run(session());
    expect([perf.listed, perf.day]).toEqual([true, "2026-12-20"]);
    // 3 requests: the first gets it, 2 more send it again
    expect(perf.skill).toEqual({ lines: want.lines, chars: want.chars, carried: want.chars * 2 });
    expect([perf.cmd.chars, perf.ref.chars]).toEqual([0, 0]);
  });

  test("no system prompt -> no list, the loads stay", async () => {
    const { perf } = await run(session(), null);
    expect([perf.listed, perf.skill.chars, perf.steps.length]).toEqual([false, 0, 2]);
  });

  test("R5: a hook block in the user message is inline text", async () => {
    next = 0;
    const block = markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:");
    const { perf } = await run([row(0, "user", { content: `go\n${block}` }), row(2, "assistant", { content: "ok" })], null);
    expect(perf.steps.map((s) => [s.name, s.route, s.chars])).toEqual([["escalate-context", "inline", block.length]]);
  });

  test("R11: the same message ids in two sessions give two request ids", async () => {
    const a = await run(session(), null, "20261220_100000_aaa111");
    const b = await run(session(), null, "20261220_100000_bbb222");
    expect([a.perf.steps[0].request, b.perf.steps[0].request]).toEqual(["20261220_100000_aaa111:2", "20261220_100000_bbb222:2"]);
  });

  test("days = every UTC day with a row", async () => {
    next = 0;
    const { days } = await run([row(0, "user", { content: "x" }), row(86_400, "assistant", { content: "y" })]);
    expect([...new Set(days)].sort()).toEqual(["2026-12-20", "2026-12-21"]);
  });
});

/**
 * A compaction appends the kept rows again under new ids; a copy keeps its old time or has a new one, and its call
 * arguments can be shortened. The call id says that a row is a copy, not its text or its time.
 */
describe("rows kept by a compaction", () => {
  const PLAN = `cat ${cmdPath("spb-plan")}`;
  const use = (s: number, id: string, name: string, args: unknown) =>
    row(s, "assistant", { tool_calls: JSON.stringify([fnCall(id, name, args)]) });
  const view = (s: number, id: string, name: string) => use(s, id, "skill_view", { name });
  const term = (s: number, id: string, command: string) => use(s, id, "terminal", { command });
  const out = (s: number, id: string, chars: number) => row(s, "tool", { content: "d".repeat(chars), tool_call_id: id });
  const say = (s: number, role: "user" | "assistant", content: string) => row(s, role, { content });
  const steps = (perf: Awaited<ReturnType<typeof run>>["perf"]) =>
    perf.steps.map((s) => [s.name, s.request, s.ts, s.waitMs, s.after]);

  /** ids 1..8 are the work, 9..15 the kept rows; then the model goes on without new input (ids 16..18). */
  function compacted() {
    next = 0;
    return [
      say(0, "user", "do the work"),
      view(4, "call_1", "debugging"),
      out(5, "call_1", 1000),
      say(6, "assistant", "half way"),
      say(7, "user", "keep going"),
      term(8, "call_2", PLAN),
      out(9, "call_2", 400),
      say(10, "user", "also check consul"),
      view(100, "call_1", "debu...[truncated]"), // new time, shortened
      out(100, "call_1", 40),
      say(6, "assistant", "half way"), // text between copied calls, old time
      say(100, "user", "keep going"), // and with a new time
      term(8, "call_2", "cat /ho...[truncated]"), // old time, shortened
      out(100, "call_2", 40),
      say(100, "user", "also check consul"), // text directly after the copied calls
      view(103, "call_3", "nomad"),
      out(104, "call_3", 200),
      say(106, "assistant", "done"),
    ];
  }

  test("copied rows add no request, step or input; `after` of earlier loads stops at the compaction", async () => {
    const { perf } = await run(compacted());
    expect(perf.requests).toBe(5); // ids 2, 4, 6, 16, 18
    expect(steps(perf)).toEqual([
      ["debugging", `${SID}:2`, t(0), 5000, 1], // sent again by 6, not by 16 and 18
      ["spb-plan", `${SID}:6`, t(7), 2000, 0],
      ["nomad", `${SID}:16`, t(10), 94_000, 0], // the last input is row 8, not a copy
    ]);
  });

  test("R2: the list is sent again after the compaction and carried by the later requests", async () => {
    const { hermesList } = await load("uses/perf-lists");
    const want = hermesList(PROMPT).skill;
    const { perf } = await run(compacted());
    // first sending: requests 2, 4, 6 (carried twice); second: 16, 18 (carried once)
    expect(perf.skill).toEqual({ lines: want.lines * 2, chars: want.chars * 2, carried: want.chars * 3 });
  });

  test("each run of copies is one compaction: a second run sends the list a third time", async () => {
    const { hermesList } = await load("uses/perf-lists");
    const want = hermesList(PROMPT).skill;
    const { perf } = await run([...compacted(), view(200, "call_3", "no..."), out(200, "call_3", 40), view(203, "call_4", "consul")]);
    expect(perf.requests).toBe(6);
    expect(perf.skill).toEqual({ lines: want.lines * 3, chars: want.chars * 3, carried: want.chars * 3 });
  });

  test("a copied tool row with a new time is no input", async () => {
    next = 0;
    const { perf } = await run([
      say(0, "user", "x"), view(1, "call_1", "debugging"), out(2, "call_1", 100), say(20, "user", "y"),
      out(30, "call_1", 40), view(31, "call_2", "nomad"), out(33, "call_2", 100),
    ], null);
    expect(steps(perf).map(([name, , ts, wait]) => [name, ts, wait])).toEqual([
      ["debugging", t(0), 2000],
      ["nomad", t(20), 13_000],
    ]);
  });

  test("the same text again in normal work counts, also after a compaction is over", async () => {
    const { perf } = await run([
      ...compacted(),
      say(200, "user", "keep going"), // typed again; the rows before it are no copies
      say(203, "assistant", "half way"),
      say(210, "user", "keep going"),
      view(212, "call_4", "consul"),
      out(213, "call_4", 100),
    ], null);
    expect(perf.requests).toBe(7);
    expect(steps(perf).at(-1)).toEqual(["consul", `${SID}:22`, t(210), 3000, 0]);
  });

  test("equal calls with other ids are two calls; a row with one new call id is no copy", async () => {
    next = 0;
    const both = JSON.stringify([fnCall("call_1", "terminal", { command: PLAN }), fnCall("call_3", "skill_view", { name: "nomad" })]);
    const { perf } = await run([
      say(0, "user", "x"),
      term(1, "call_1", PLAN), out(2, "call_1", 400),
      term(3, "call_2", PLAN), out(4, "call_2", 400),
      row(5, "assistant", { tool_calls: both }), out(6, "call_3", 100),
    ], null);
    expect(perf.requests).toBe(3);
    expect(perf.steps.map((s) => [s.name, s.request])).toEqual([
      ["spb-plan", `${SID}:2`], ["spb-plan", `${SID}:4`], ["nomad", `${SID}:6`],
    ]);
  });
});
