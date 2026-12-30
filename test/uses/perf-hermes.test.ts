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
