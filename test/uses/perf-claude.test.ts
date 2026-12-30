/**
 * RED T1: src/uses/perf-claude.ts `openClaude`: claude transcript records -> facts; checked through trackThread.
 * Shapes: one assistant record per content block, `message.id` shared by the blocks of a request.
 */
import { describe, expect, test } from "bun:test";
import { LEAK, cmdPath, load, markerBlock } from "./fixtures";
import { claudeAttachment, claudeUser, slashCommand } from "./stores";
import {
  compactBoundary, listing, readThread, reply, savedNotice, skillBody, store, t, textBlock, toolResult, toolUse, usage,
} from "./perf-fixtures";

const SID = "c1a0de00-0000-4000-8000-0000000000f1";
const FILE = `/nonexistent-oas/.claude/projects/-p/${SID}.jsonl`;
const open = async (file = FILE) => (await load("uses/perf-claude")).openClaude(file, store("claude"));
const run = async (records: unknown[], file = FILE) => readThread(await open(file), records);

describe("loads", () => {
  test("a Skill load: wait to the result, text of the body, context of the request", async () => {
    const { perf, meta } = await run([
      claudeUser(SID, t(0), "please debug"),
      reply(SID, 2, "msg_1", textBlock("ok"), usage(10, 3000, 20000)),
      reply(SID, 2, "msg_1", toolUse("toolu_1", "Skill", { skill: "debugging" }), usage(10, 3000, 20000)),
      toolResult(SID, 2.05, "toolu_1", "Launching skill: debugging"),
      skillBody(SID, 2.06, "toolu_1", "B".repeat(4000)),
      reply(SID, 5, "msg_2", textBlock("done"), usage(10, 100, 23000)),
    ]);
    expect([meta.agent, meta.alias, meta.sessionId]).toEqual(["claude", "main", SID]);
    expect(perf.steps).toEqual([
      {
        agent: "claude", alias: "main", sessionId: SID, thread: meta.thread,
        request: "msg_1", ts: t(0), target: "item", kind: "any", name: "debugging", route: "tool",
        waitMs: 2050, share: 1, calls: 1,
        chars: 4000, // the body, not the 26 characters of the result
        ctx: 23010, // 10 + 3000 + 20000
        after: 0,
      },
    ]);
    expect([perf.requests, perf.day]).toEqual([2, "2026-12-20"]);
  });

  test("blocks of one message.id are one request with 2 calls; an array result is its text", async () => {
    const { perf } = await run([
      claudeUser(SID, t(0), "go"),
      reply(SID, 1, "msg_1", toolUse("toolu_1", "Read", { file_path: cmdPath("spb-plan") })),
      reply(SID, 1.5, "msg_1", toolUse("toolu_2", "Bash", { command: "ls /tmp", description: "list" })),
      toolResult(SID, 3, "toolu_1", [{ type: "text", text: "a".repeat(120) }, { type: "text", text: "b".repeat(80) }]),
      toolResult(SID, 4, "toolu_2", "x"),
      reply(SID, 6, "msg_2", textBlock("done")),
    ]);
    expect(perf.requests).toBe(2);
    expect(perf.steps.map((s) => [s.name, s.route, s.share, s.calls, s.chars, s.waitMs])).toEqual([
      ["spb-plan", "file", 0.5, 1, 200, 3000],
    ]);
  });

  test("R13: oversized output says where it was saved; the read of that file is a step of the same load", async () => {
    const path = "/nonexistent-oas/.claude/projects/-p/s/tool-results/toolu_1.txt";
    const notice = savedNotice(path);
    const { facts, perf } = await run([
      claudeUser(SID, t(0), "go"),
      reply(SID, 1, "msg_1", toolUse("toolu_1", "mcp__cmd-pallet__cmd_get", { name: "abw-remote" })),
      toolResult(SID, 2, "toolu_1", notice),
      reply(SID, 4, "msg_2", toolUse("toolu_2", "Read", { file_path: path })),
      toolResult(SID, 5, "toolu_2", "c".repeat(9000)),
      reply(SID, 7, "msg_3", textBlock("done")),
    ]);
    expect(facts.filter((f) => f.t === "result").map((f) => (f.t === "result" ? f.saved : ""))).toEqual([path, null]);
    expect(perf.steps.map((s) => [s.name, s.request, s.chars, s.waitMs])).toEqual([
      ["abw-remote", "msg_1", notice.length, 2000],
      ["abw-remote", "msg_2", 9000, 3000],
    ]);
  });

  test("R13: a ToolSearch for the cmd tools is a search step", async () => {
    const { perf } = await run([
      claudeUser(SID, t(0), "go"),
      reply(SID, 1, "msg_1", toolUse("toolu_1", "ToolSearch", { query: "select:mcp__cmd-pallet__cmd_get", max_results: 5 })),
      toolResult(SID, 2, "toolu_1", [{ type: "tool_reference", tool_name: "mcp__cmd-pallet__cmd_get" }]),
      reply(SID, 3, "msg_2", textBlock("done")),
    ]);
    expect(perf.steps.map((s) => [s.target, s.name, s.waitMs])).toEqual([["search", "", 2000]]);
  });
});

describe("lists and compaction", () => {
  const content = "- pi:spb-plan: Plan a change\n- pi:_references:plan:x: Notes\n- debugging: Find the root cause";

  test("R14: the skill_listing attachment is the list of the thread", async () => {
    const { claudeList } = await load("uses/perf-lists");
    const want = claudeList(content);
    const { perf } = await run([
      listing(SID, 0, content),
      claudeUser(SID, t(1), "go"),
      reply(SID, 2, "msg_1", textBlock("a")),
      claudeUser(SID, t(3), "more"),
      reply(SID, 4, "msg_2", textBlock("b")),
    ]);
    expect(perf.listed).toBe(true);
    expect([perf.cmd.lines, perf.ref.lines, perf.skill.lines]).toEqual([1, 1, 1]);
    expect(perf.cmd).toEqual({ lines: 1, chars: want.cmd.chars, carried: want.cmd.chars }); // sent again by msg_2
    expect(perf.skill).toEqual({ lines: 1, chars: want.skill.chars, carried: want.skill.chars });
  });

  test("R1: compact_boundary ends the carried text", async () => {
    const { perf } = await run([
      claudeUser(SID, t(0), "go"),
      reply(SID, 1, "msg_1", toolUse("toolu_1", "Read", { file_path: cmdPath("spb-plan") })),
      toolResult(SID, 2, "toolu_1", "abcd"),
      reply(SID, 3, "msg_2", textBlock("a")),
      compactBoundary(SID, 4),
      reply(SID, 5, "msg_3", textBlock("b")),
    ]);
    expect(perf.steps[0].after).toBe(0);
  });
});

describe("R5 inline text", () => {
  const block = markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:");
  const hook = {
    ...claudeAttachment(SID, t(0.5), {
      type: "hook_additional_context", content: [block], hookName: "UserPromptSubmit", toolUseID: "hook-1", hookEvent: "UserPromptSubmit",
    }),
    rendered: [{ content: block }],
    renderedRole: "user",
  };

  test("R5: a hook marker block is inline text of its own size, once", async () => {
    const { perf } = await run([claudeUser(SID, t(0), "go :cmd-pallet-escalate:"), hook, reply(SID, 2, "msg_1", textBlock("a"))]);
    expect(perf.steps.map((s) => [s.name, s.route, s.request, s.chars, s.calls, s.waitMs])).toEqual([
      ["escalate-context", "inline", null, block.length, 0, null],
    ]);
  });

  test("R5: the expansion after <command-name> is inline text", async () => {
    const expansion = "E".repeat(1200);
    const { perf } = await run([
      claudeUser(SID, t(0), slashCommand("spb-plan", "now")),
      claudeUser(SID, t(0), [{ type: "text", text: expansion }], { isMeta: true }),
      reply(SID, 2, "msg_1", textBlock("a")),
      reply(SID, 3, "msg_2", textBlock("b")),
    ]);
    expect(perf.steps.map((s) => [s.name, s.route, s.chars, s.after])).toEqual([["spb-plan", "inline", 1200, 1]]);
  });

  test("R5: a built-in command and a plain isMeta record are no load", async () => {
    const { perf } = await run([
      claudeUser(SID, t(0), slashCommand("compact")),
      claudeUser(SID, t(0), "<local-command-stdout>ok</local-command-stdout>"),
      claudeUser(SID, t(1), [{ type: "text", text: "a reminder of the harness" }], { isMeta: true }),
      reply(SID, 2, "msg_1", textBlock("a")),
    ]);
    expect(perf.steps).toEqual([]);
  });
});

describe("threads", () => {
  test("a sub-agent is a thread of its own in the same session", async () => {
    const records = [
      claudeUser(SID, t(0), "Brief", { isSidechain: true, agentId: "a1" }),
      reply(SID, 1, "msg_9", textBlock("a"), usage(), { isSidechain: true, agentId: "a1" }),
    ];
    const sub = await run(records, `/nonexistent-oas/.claude/projects/-p/${SID}/subagents/agent-a1.jsonl`);
    const main = await run([claudeUser(SID, t(0), "go")]);
    expect(sub.meta.sessionId).toBe(SID);
    expect(sub.meta.thread).not.toBe(main.meta.thread);
    expect(sub.perf.requests).toBe(1);
  });

  test("days = every UTC day with a record", async () => {
    const { days } = await run([claudeUser(SID, t(0), "go"), reply(SID, 86_400, "msg_1", textBlock("a"))]);
    expect([...new Set(days)].sort()).toEqual(["2026-12-20", "2026-12-21"]);
  });

  test("metadata only: no prompt, result or list text in facts or steps", async () => {
    const { facts, meta, perf } = await run([
      listing(SID, 0, `- debugging: ${LEAK}`),
      claudeUser(SID, t(1), LEAK),
      reply(SID, 2, "msg_1", toolUse("toolu_1", "Skill", { skill: "debugging", args: LEAK })),
      toolResult(SID, 3, "toolu_1", LEAK),
      skillBody(SID, 3, "toolu_1", LEAK),
    ]);
    expect(perf.steps.length).toBe(1);
    expect(JSON.stringify([facts, meta, perf])).not.toContain("PROMPT-TEXT");
    expect(JSON.stringify([facts, meta, perf])).not.toContain("SECRET");
  });
});
