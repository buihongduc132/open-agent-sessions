/**
 * RED T1: `detectLoads(tool, input): LoadRef[]` of src/uses/detect.ts, the load view of the same walker (R7, R13).
 */
import { describe, expect, test } from "bun:test";
import type { LoadRef } from "../../src/uses/perf-types";
import { cmdPath, load, ref, skillPath, sortRefs } from "./fixtures";

const byText = (a: LoadRef, b: LoadRef) => `${a.target}|${a.name}`.localeCompare(`${b.target}|${b.name}`);
async function loads(tool: string, input: unknown): Promise<LoadRef[]> {
  return [...((await load("uses/detect")).detectLoads(tool, input) as LoadRef[])].sort(byText);
}
const bash = (command: string) => loads("Bash", { command });

const HOME = "/nonexistent-oas";
const PROMPTS = `${HOME}/.pi/agent/prompts`;
const REF_FILE = `${PROMPTS}/_references/plan/_gotcha-code.md`;
const REF = { target: "ref", kind: "cmd", name: "_references/plan/_gotcha-code.md", route: "file" };
const itemLoad = (kind: string, name: string, route: "tool" | "file") => ({ target: "item", kind, name, route });
/** The kind and route of a search are not fixed by the contract. */
const searches = (found: LoadRef[]) => found.map((l) => [l.target, l.name]);
const ONE_SEARCH = [["search", ""]];

describe("items", () => {
  test("by name: route tool, kind and name as detectToolUse gives them", async () => {
    expect(await loads("Skill", { skill: "debugging" })).toEqual([itemLoad("any", "debugging", "tool")]);
    expect(await loads("Skill", { skill: "pi:spb-plan" })).toEqual([itemLoad("cmd", "spb-plan", "tool")]);
    expect(await loads("skill_view", { name: "debugging" })).toEqual([itemLoad("any", "debugging", "tool")]);
    expect(await loads("mcp__cmd-pallet__cmd_get", { name: "abw-remote" })).toEqual([itemLoad("any", "abw-remote", "tool")]);
    expect(await loads("cmd_palette", { subaction: "run", name: "abw-remote" })).toEqual([itemLoad("any", "abw-remote", "tool")]);
    expect(await loads("call_mcp_tool", { ServerName: "cmd-pallet", ToolName: "cmd_get", Arguments: { name: "abw-remote" } })).toEqual([
      itemLoad("any", "abw-remote", "tool"),
    ]);
  });

  test("opened as a file: route file", async () => {
    expect(await loads("Read", { file_path: skillPath("abw") })).toEqual([itemLoad("skill", "abw", "file")]);
    expect(await bash(`sed -n 1,80p ${cmdPath("abw-remote")}`)).toEqual([itemLoad("cmd", "abw-remote", "file")]);
  });
});

describe("files behind an item (target ref)", () => {
  test("`_references` and `_script` below every cmd root; name = the path from that segment", async () => {
    const roots = [
      PROMPTS,
      `${HOME}/dev/cli-agent-cmd/cmds/pi`,
      `${HOME}/.cache/cmd-pallet/repo/cmds/pi`,
      `${HOME}/.codex/prompts`,
      `${HOME}/.claude-clipwx/commands/pi`,
    ];
    for (const root of roots) {
      expect(await loads("Read", { file_path: `${root}/_references/plan/_gotcha-code.md` })).toEqual([REF]);
    }
    expect(await bash(`cat ${PROMPTS}/_script/disk/run.py`)).toEqual([
      { target: "ref", kind: "cmd", name: "_script/disk/run.py", route: "file" },
    ]);
  });

  test("a file in a skill folder: kind skill, name `<skill>/<path>`", async () => {
    const tips = `${HOME}/.agents/skills/abw/references/tips.md`;
    expect(await loads("Read", { file_path: tips })).toEqual([
      { target: "ref", kind: "skill", name: "abw/references/tips.md", route: "file" },
    ]);
    expect(await bash(`cat ${HOME}/.claude/skills/abw/scripts/run.sh`)).toEqual([
      { target: "ref", kind: "skill", name: "abw/scripts/run.sh", route: "file" },
    ]);
    expect(await loads("read_file", { path: `${HOME}/.hermes/skills/devops/nomad/references/jobs.md` })).toEqual([
      { target: "ref", kind: "skill", name: "nomad/references/jobs.md", route: "file" },
    ]);
  });

  test("one shell call that opens an item and a ref file -> 2 loads", async () => {
    expect(await bash(`cat ${cmdPath("spb-plan")} ${REF_FILE}`)).toEqual([itemLoad("cmd", "spb-plan", "file"), REF as LoadRef]);
  });

  test("codex exec JavaScript", async () => {
    const js = `const r = await tools.exec_command({cmd:"cat ${REF_FILE}"});\ntext(r.output);`;
    expect(await loads("exec", js)).toEqual([REF]);
  });
});

describe("R13 searches and saved output", () => {
  test("R13: a ToolSearch whose query names a cmd tool is a search", async () => {
    for (const query of ["select:mcp__cmd-pallet__cmd_get", "cmd_search", "+cmd_list prompts", "cmd_palette run", "cmd-pallet"]) {
      expect([query, searches(await loads("ToolSearch", { query, max_results: 5 }))]).toEqual([query, ONE_SEARCH]);
    }
  });

  test("R13: another ToolSearch is nothing", async () => {
    expect(await loads("ToolSearch", { query: "select:Read,Edit,Grep" })).toEqual([]);
    expect(await loads("ToolSearch", { query: "notebook jupyter" })).toEqual([]);
  });

  test("the search tools of cmd-pallet", async () => {
    expect(searches(await loads("mcp__cmd-pallet__cmd_list", { filter: "plan" }))).toEqual(ONE_SEARCH);
    expect(searches(await loads("mcp__cmd-pallet__cmd_search", { query: "plan" }))).toEqual(ONE_SEARCH);
    expect(searches(await loads("cmd_palette", { subaction: "list", query: "plan" }))).toEqual(ONE_SEARCH);
    expect(searches(await loads("mcp__cmd-pallet__cmd_palette", { subaction: "search", query: "plan" }))).toEqual(ONE_SEARCH);
    expect(searches(await loads("call_mcp_tool", { ServerName: "cmd-pallet", ToolName: "cmd_list", Arguments: {} }))).toEqual(ONE_SEARCH);
  });

  const shell = [
    `rg -n deploy ${PROMPTS}/`,
    `grep -rl deploy ${PROMPTS}/_references`,
    `fd . ${HOME}/dev/cli-agent-cmd/cmds/pi`,
    `find ${HOME}/.hermes/skills -name SKILL.md`,
    `ls ${HOME}/.agents/skills`,
    `eza ${HOME}/.claude/skills/`,
  ];
  for (const command of shell) {
    test(`shell search over a cmd or skill root: ${command.split(" ")[0]}`, async () => {
      expect(searches(await bash(command))).toEqual(ONE_SEARCH);
    });
  }

  test("the same commands elsewhere are nothing", async () => {
    for (const command of ["rg -n deploy src/", "ls /tmp", `find ${HOME}/proj -name '*.md'`, `grep -r deploy ${HOME}/proj/docs`]) {
      expect([command, await bash(command)]).toEqual([command, []]);
    }
  });

  test("R13: a read of a saved, oversized result is target `saved`, name = its path", async () => {
    const path = `${HOME}/.claude/projects/-p/11111111-2222-4333-8444-555555555555/tool-results/toolu_abc.txt`;
    for (const found of [await loads("Read", { file_path: path }), await bash(`cat ${path}`)]) {
      expect(found.map((l) => [l.target, l.name, l.route])).toEqual([["saved", path, "file"]]);
    }
    expect(await loads("Read", { file_path: `${HOME}/proj/src/a.ts` })).toEqual([]);
  });
});

describe("R7 no load", () => {
  test("R7: a write of an item or of a ref file is no load", async () => {
    expect(await loads("Edit", { file_path: skillPath("abw"), old_string: "a", new_string: "b" })).toEqual([]);
    expect(await loads("Write", { file_path: REF_FILE, content: "x" })).toEqual([]);
    expect(await bash(`echo x > ${REF_FILE}`)).toEqual([]);
    expect(await bash(`sed -i s/a/b/ ${cmdPath("spb-plan")}`)).toEqual([]);
  });

  test("R7: one call that opens more than 10 items (scan) is no load", async () => {
    const files = Array.from({ length: 11 }, (_, i) => cmdPath(`item-${i}`)).join(" ");
    expect(await bash(`cat ${files}`)).toEqual([]);
  });
});

describe("detectToolUse stays as it is", () => {
  test("a call that also reads a `_references` file and searches: only the item use", async () => {
    const command = `cat ${cmdPath("spb-plan")} ${REF_FILE} && rg -n deploy ${PROMPTS}/`;
    const mod = await load("uses/detect");
    expect(sortRefs(mod.detectToolUse("Bash", { command }))).toEqual([ref("cmd", "spb-plan", "read")]);
    expect(mod.detectToolUse("Read", { file_path: REF_FILE })).toEqual([]);
    expect(mod.detectToolUse("ToolSearch", { query: "select:mcp__cmd-pallet__cmd_get" })).toEqual([]);
    expect((await bash(command)).map((l) => l.target)).toEqual(["item", "ref", "search"]);
  });
});

describe("shell text is no part of a file name", () => {
  const FILE = `${PROMPTS}/_script/spb-reuse-refactor/size_ratchet.py`;
  const NAME = "_script/spb-reuse-refactor/size_ratchet.py";
  const refNames = async (command: string) => (await bash(command)).filter((l) => l.target === "ref").map((l) => l.name);

  test("a path inside a quoted `$(...)` of a sed script ends at the file name", async () => {
    for (const inner of [`rg -n 'EXCLUDE *=' ${FILE} | cut -d: -f1`, `grep -n x ${FILE}`]) {
      expect(await refNames(`sed -n "$(${inner}),+6p" ${FILE}`)).toEqual([NAME]);
    }
  });

  test("the same when nothing else in the command reads that file", async () => {
    const found = await refNames(`sed -n "$(grep -n x ${FILE} | cut -d: -f1),+6p" /tmp/notes.txt`);
    expect(found.filter((name) => name !== NAME)).toEqual([]);
  });

  test("an awk program is no file below the folder of `cd`", async () => {
    const cd = `cd ${PROMPTS}/_script/ops-disk-cleanup`;
    const awk = `awk -F'\\t' '{printf "%s\\t%s\\n",substr($1,1,60),$2}'`;
    expect(await refNames(`${cd} && grep -i beet held.tsv | ${awk} | sort`)).toEqual([]);
    expect(await refNames(`${cd} && ${awk} held.tsv`)).toEqual(["_script/ops-disk-cleanup/held.tsv"]);
  });
});
