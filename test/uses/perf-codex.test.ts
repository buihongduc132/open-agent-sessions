/**
 * RED T1: src/uses/perf-codex.ts `openCodex`. Real order of one request: model records (reasoning, calls), their
 * outputs, then `event_msg token_count`, whose `info.last_token_usage.input_tokens` is the context of the request.
 */
import { describe, expect, test } from "bun:test";
import { cmdPath, load, markerBlock } from "./fixtures";
import { readThread, store, t } from "./perf-fixtures";

const SID = "01a2a000-0000-7000-8000-00000000c0f1";
const SUB = "01a2a000-0000-7000-8000-00000000c0f2";
const FILE = `/nonexistent-oas/.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${SID}.jsonl`;

let ordinal = 0;
const line = (s: number, type: string, payload: Record<string, unknown>, at = ++ordinal) => ({
  timestamp: t(s),
  ordinal: at,
  type,
  payload,
});
const meta = (over: Record<string, unknown> = {}) =>
  line(0, "session_meta", { session_id: SID, id: SID, timestamp: t(0), cwd: "/nonexistent-oas/proj", source: "cli", thread_source: "user", ...over }, 0);
const message = (s: number, role: string, text: string, at?: number) =>
  line(s, "response_item", { type: "message", id: `m${s}`, role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] }, at);
const reasoning = (s: number, at?: number) => line(s, "response_item", { type: "reasoning", id: `rs${s}`, summary: [], encrypted_content: "x" }, at);
const exec = (s: number, callId: string, cmd: string, at?: number) =>
  line(s, "response_item", {
    type: "custom_tool_call", id: `ct${callId}`, status: "completed", call_id: callId, name: "exec",
    input: `const r = await tools.exec_command({cmd:${JSON.stringify(cmd)}});\ntext(r.output);`,
  }, at);
const execOut = (s: number, callId: string, chars: number, at?: number) =>
  line(s, "response_item", { type: "custom_tool_call_output", id: `o${callId}`, call_id: callId, output: [{ type: "input_text", text: "o".repeat(chars) }] }, at);
const usageOf = (input_tokens: number) => ({
  input_tokens, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0, total_tokens: input_tokens + 10,
});
const tokens = (s: number, context: number, at?: number) =>
  line(s, "event_msg", { type: "token_count", info: { total_token_usage: usageOf(99999), last_token_usage: usageOf(context), model_context_window: 200000 }, rate_limits: null }, at);
const compacted = (s: number) => line(s, "compacted", { message: "", replacement_history: [] });

const SKILLS = "<skills_instructions>\n### Available skills\n- abw: x (file: r0/abw/SKILL.md)\n- debugging: y (file: r0/debugging/SKILL.md)\n</skills_instructions>";
const open = async (file = FILE) => (await load("uses/perf-codex")).openCodex(file, store("codex"));
const run = async (records: unknown[], file = FILE) => readThread(await open(file), records);

describe("requests", () => {
  test("a load: wait to the output, context from the token_count that follows", async () => {
    const { perf, meta: thread } = await run([
      meta(),
      message(0, "developer", SKILLS),
      message(1, "user", "go"),
      reasoning(4),
      exec(5, "call_1", `cat ${cmdPath("spb-plan")}`),
      execOut(7, "call_1", 2000),
      tokens(7.5, 15000),
      reasoning(9),
      message(10, "assistant", "done"),
      tokens(10.5, 16000),
    ]);
    expect([thread.agent, thread.sessionId, thread.thread]).toEqual(["codex", SID, SID]);
    expect(perf.requests).toBe(2);
    expect(perf.steps.map((s) => [s.target, s.kind, s.name, s.route, s.ts, s.waitMs, s.share, s.calls, s.chars, s.ctx, s.after])).toEqual([
      ["item", "cmd", "spb-plan", "file", t(1), 6000, 1, 1, 2000, 15000, 0],
    ]);
    expect(perf.steps[0].request).toStartWith(`${SID}#`);
    expect([perf.listed, perf.skill.lines, perf.cmd.lines]).toEqual([true, 2, 0]);
  });

  test("calls stay in one request until token_count, also after an output", async () => {
    const { perf } = await run([
      meta(), message(1, "user", "go"),
      reasoning(2),
      exec(3, "call_1", `cat ${cmdPath("aaa")}`),
      execOut(4, "call_1", 100),
      exec(5, "call_2", `cat ${cmdPath("bbb")}`),
      execOut(6, "call_2", 200),
      tokens(6.5, 1000),
    ]);
    expect(perf.requests).toBe(1);
    expect(perf.steps.map((s) => [s.name, s.share, s.waitMs, s.ctx])).toEqual([
      ["aaa", 0.5, 3000, 1000], // t(4) - t(1)
      ["bbb", 0.5, 5000, 1000], // t(6) - t(1)
    ]);
    expect(perf.steps[0].request).toBe(perf.steps[1].request!);
  });

  test("a function_call with a string output", async () => {
    const { perf } = await run([
      meta(), message(1, "user", "go"),
      line(2, "response_item", { type: "function_call", status: "completed", id: "fc1", call_id: "call_1", name: "exec_command", arguments: JSON.stringify({ cmd: `cat ${cmdPath("spb-plan")}` }) }),
      line(3, "response_item", { type: "function_call_output", id: "fo1", call_id: "call_1", output: "o".repeat(300) }),
      tokens(3.5, 500),
    ]);
    expect(perf.steps.map((s) => [s.name, s.chars, s.waitMs, s.ctx])).toEqual([["spb-plan", 300, 2000, 500]]);
  });

  test("R1: `compacted` ends the carried text", async () => {
    const head = [meta(), message(1, "user", "go"), exec(2, "call_1", `cat ${cmdPath("spb-plan")}`), execOut(3, "call_1", 40), tokens(3.5, 1)];
    const second = [reasoning(4), tokens(4.5, 2)];
    const third = [message(5, "user", "more"), reasoning(6), tokens(6.5, 3)];
    expect((await run([...head, ...second, ...third])).perf.steps[0].after).toBe(1);
    expect((await run([...head, ...second, compacted(4.7), ...third])).perf.steps[0].after).toBe(0);
  });

  test("R13: a shell search over the prompts root is a search step", async () => {
    const { perf } = await run([
      meta(), message(1, "user", "go"), exec(2, "call_1", "rg -n deploy /nonexistent-oas/.codex/prompts/"), execOut(3, "call_1", 50), tokens(3.5, 1),
    ]);
    expect(perf.steps.map((s) => [s.target, s.name, s.waitMs])).toEqual([["search", "", 2000]]);
  });

  test("R5: a hook block in a developer message is inline text", async () => {
    const block = markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:");
    const { perf } = await run([meta(), message(1, "developer", block), message(2, "user", ":cmd-pallet-escalate: go"), reasoning(3), tokens(4, 1)]);
    expect(perf.steps.map((s) => [s.name, s.route, s.chars])).toEqual([["escalate-context", "inline", block.length]]);
  });
});

describe("sub-agent", () => {
  test("records below subagent_history_start_ordinal are the copy of the parent: skipped", async () => {
    const { perf, meta: thread } = await run(
      [
        meta({
          id: SUB, forked_from_id: SID, parent_thread_id: SID, thread_source: "subagent",
          source: { subagent: { thread_spawn: { parent_thread_id: SID } } }, subagent_history_start_ordinal: 10,
        }),
        message(1, "user", "parent asks", 1),
        exec(2, "call_p", `cat ${cmdPath("parent-item")}`, 2),
        execOut(3, "call_p", 100, 3),
        tokens(3.5, 100, 4),
        message(4, "user", "brief", 10),
        exec(6, "call_s", `cat ${cmdPath("child-item")}`, 11),
        execOut(7, "call_s", 100, 12),
        tokens(7.5, 200, 13),
      ],
      FILE.replace(SID, SUB),
    );
    expect([thread.sessionId, thread.thread]).toEqual([SUB, SUB]); // as the uses of round 1
    expect(perf.requests).toBe(1);
    expect(perf.steps.map((s) => [s.name, s.waitMs, s.ctx])).toEqual([["child-item", 3000, 200]]);
    expect(perf.steps[0].request).toStartWith(`${SUB}#`); // R11: codex ids carry their thread
  });

  test("days = every UTC day with a record", async () => {
    const { days } = await run([meta(), message(1, "user", "go"), reasoning(86_400), tokens(86_401, 1)]);
    expect([...new Set(days)].sort()).toEqual(["2026-12-20", "2026-12-21"]);
  });
});
