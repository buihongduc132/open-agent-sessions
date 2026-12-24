/**
 * RED [U1] (RT1): the stats metric `skills` = cmd and skill loads (called + read), names from detectToolUse.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { METRIC_LABELS } from "../../src/dash/copy";
import { extractClaudeStats } from "../../src/stats/extract/claude";
import { extractPiStats } from "../../src/stats/extract/pi";
import { ROWCACHE_PARSER_VERSION } from "../../src/stats/rowcache";
import { at, cmdPath, sandbox, skillPath, writeJsonl } from "./fixtures";
import { claudeTool } from "./stores";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = sandbox()));
afterEach(() => done());

describe("stats metric `skills`", () => {
  test("claude row counts a SKILL.md read and a cmd load; edits and listings are no load", () => {
    const sid = "s-stats";
    const file = writeJsonl(join(root, `${sid}.jsonl`), [
      claudeTool(sid, at(0), "Skill", { skill: "deploy" }),
      claudeTool(sid, at(1), "Read", { file_path: skillPath("abw") }),
      claudeTool(sid, at(2), "mcp__cmd-pallet__cmd_get", { name: "spb-plan" }),
      claudeTool(sid, at(3), "Bash", { command: `cat ${cmdPath("abw-remote")}` }),
      claudeTool(sid, at(4), "Edit", { file_path: skillPath("edited-one"), old_string: "a", new_string: "b" }),
      claudeTool(sid, at(5), "mcp__cmd-pallet__cmd_list", { filter: "noise" }),
    ]);
    const row = extractClaudeStats(file, { agent: "claude", alias: "main", enabled: true });
    expect(row.skills).toEqual({ deploy: 1, abw: 1, "spb-plan": 1, "abw-remote": 1 });
  });

  test("pi row counts a SKILL.md read and a cmd load", () => {
    const call = (name: string, args: Record<string, unknown>) => ({
      type: "message",
      timestamp: at(1),
      message: { role: "assistant", content: [{ type: "toolCall", id: name, name, arguments: args }] },
    });
    const file = writeJsonl(join(root, "pi.jsonl"), [
      { type: "session", id: "pi-1", timestamp: at(0), cwd: "/nonexistent-oas/proj-gamma" },
      call("read", { path: skillPath("abw") }),
      call("cmd_palette", { subaction: "read", name: "spb-plan" }),
    ]);
    const row = extractPiStats(file, { agent: "pi", alias: "main", enabled: true });
    expect(row.skills).toEqual({ abw: 1, "spb-plan": 1 });
  });

  test("row cache version is bumped, so old rows are computed again", () => {
    expect(ROWCACHE_PARSER_VERSION).toBe("stats-2");
  });

  test("dashboard label", () => {
    expect(METRIC_LABELS.skills).toBe("Cmd / skill loads");
  });
});
