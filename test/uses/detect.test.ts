/**
 * RED [U1]: detection rules D0-D4, D8 and the inject-hook marker. Module: src/uses/detect.ts (pure).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { RefKind, UseHow, UseRef } from "../../src/uses/types";
import { ALL_TIME, cmdPath, load, markerBlock, ref, sandbox, skillPath, sortRefs, writeJsonl } from "./fixtures";
import { slashCommand } from "./stores";

const mod = () => load("uses/detect");
const tool = async (name: string, input: unknown): Promise<UseRef[]> => sortRefs((await mod()).detectToolUse(name, input));
const bash = (command: string) => tool("Bash", { command });
const typed = async (text: string): Promise<UseRef[]> => sortRefs((await mod()).detectTyped(text));
const injected = async (text: string): Promise<UseRef[]> => sortRefs((await mod()).detectInjected(text));
const read = (name: string, kind: RefKind = "skill") => ref(kind, name, "read");

const HOME = "/nonexistent-oas";
const PROMPTS = `${HOME}/.pi/agent/prompts`;

describe("normalizeName (D0)", () => {
  const cases: [string, { kind: RefKind; name: string } | null][] = [
    ["pi:spb-plan", { kind: "cmd", name: "spb-plan" }],
    ["cmd-pallet/abw-remote", { kind: "cmd", name: "abw-remote" }],
    ["skill/abw", { kind: "skill", name: "abw" }],
    ["debugging", { kind: "any", name: "debugging" }],
    ["  /debugging ", { kind: "any", name: "debugging" }],
    ["/pi:help", { kind: "cmd", name: "help" }],
    ["omo-skills/verifier-loop", { kind: "any", name: "verifier-loop" }],
    ["superpowers:writing-plans", { kind: "any", name: "superpowers:writing-plans" }],
    ["wkf__cheering", { kind: "any", name: "wkf__cheering" }],
    ["pi:_references:plan:x", null],
    ["_agent/verifier", null],
    ["omo/_private", null],
  ];
  for (const [raw, want] of cases) {
    test(JSON.stringify(raw), async () => {
      expect((await mod()).normalizeName(raw)).toEqual(want);
    });
  }
});

describe("called by name (D1)", () => {
  test("`pi:spb-plan` Skill call", async () => {
    expect(await tool("Skill", { skill: "pi:spb-plan" })).toEqual([ref("cmd", "spb-plan", "called")]);
  });
  test("Skill with skill/ prefix, bare name, plugin name, _ segment", async () => {
    expect(await tool("Skill", { skill: "skill/abw", args: "x" })).toEqual([ref("skill", "abw", "called")]);
    expect(await tool("Skill", { skill: "superpowers:writing-plans" })).toEqual([ref("any", "superpowers:writing-plans", "called")]);
    expect(await tool("Skill", { skill: "pi:_references:plan:x" })).toEqual([]);
  });
  test("skill_view -> any", async () => {
    expect(await tool("skill_view", { name: "debugging" })).toEqual([ref("any", "debugging", "called")]);
  });
  test("any tool name ending cmd_get", async () => {
    for (const name of ["cmd_get", "mcp__cmd-pallet__cmd_get", "mcp_cmd_pallet_cmd_get"]) {
      expect(await tool(name, { name: "spb-plan" })).toEqual([ref("any", "spb-plan", "called")]);
    }
  });
  test("cmd_palette read / run -> called; list / help / search -> nothing", async () => {
    for (const subaction of ["read", "run"]) {
      expect(await tool("mcp__cmd-pallet__cmd_palette", { subaction, name: "abw-remote" })).toEqual([ref("any", "abw-remote", "called")]);
    }
    expect(await tool("cmd_palette", { subaction: "list", query: "abw-remote" })).toEqual([]);
    expect(await tool("cmd_palette", { subaction: "help", name: "abw-remote" })).toEqual([]);
    expect(await tool("mcp__cmd-pallet__cmd_list", { filter: "abw-remote" })).toEqual([]);
    expect(await tool("mcp__cmd-pallet__cmd_search", { query: "abw-remote" })).toEqual([]);
  });
  test("agy call_mcp_tool cmd_get (Arguments object or JSON string)", async () => {
    for (const Arguments of [{ name: "abw-remote" }, JSON.stringify({ name: "abw-remote" })]) {
      expect(await tool("call_mcp_tool", { ServerName: "cmd-pallet", ToolName: "cmd_get", Arguments })).toEqual([
        ref("any", "abw-remote", "called"),
      ]);
    }
    expect(await tool("call_mcp_tool", { ServerName: "cmd-pallet", ToolName: "cmd_list", Arguments: {} })).toEqual([]);
  });
  test("hermes tool_call{name, arguments}", async () => {
    expect(await tool("tool_call", { name: "mcp_cmd_pallet_cmd_get", arguments: JSON.stringify({ name: "abw-remote" }) })).toEqual([
      ref("any", "abw-remote", "called"),
    ]);
  });
  test("hermes tool_call{calls[]} given as a JSON string", async () => {
    const calls = JSON.stringify([
      { name: "skill_view", arguments: { name: "abw" } },
      { name: "terminal", arguments: JSON.stringify({ command: `cat ${HOME}/.hermes/skills/devops/nomad/SKILL.md` }) },
    ]);
    expect(await tool("tool_call", { calls })).toEqual(sortRefs([ref("any", "abw", "called"), read("nomad")]));
  });
  test("cmd-pallet read | get | run on a shell -> called; list / search -> nothing", async () => {
    for (const verb of ["read", "get", "run"]) {
      expect(await bash(`cmd-pallet ${verb} spb-plan`)).toEqual([ref("any", "spb-plan", "called")]);
    }
    expect(await bash("cmd-pallet list")).toEqual([]);
    expect(await bash("cmd-pallet search spb-plan")).toEqual([]);
  });
});

describe("A1.1 grok use_tool and search_replace", () => {
  test("use_tool{tool_name, tool_input} is unwrapped", async () => {
    const wrap = (tool_name: string, tool_input: Record<string, unknown>) => tool("use_tool", { tool_name, tool_input });
    expect(await wrap("cmd-pallet__cmd_get", { name: "abw-remote" })).toEqual([ref("any", "abw-remote", "called")]);
    expect(await wrap("cmd-pallet__cmd_palette", { subaction: "run", name: "abw-remote" })).toEqual([ref("any", "abw-remote", "called")]);
    expect(await wrap("cmd-pallet__cmd_list", { filter: "abw-remote" })).toEqual([]);
    expect(await wrap("cmd-pallet__cmd_palette", { subaction: "list", query: "abw-remote" })).toEqual([]);
  });
  test("search_replace -> edit, path argument only", async () => {
    const input = { file_path: skillPath("abw"), old_string: `cat ${skillPath("noise")}`, new_string: "x" };
    expect(await tool("search_replace", input)).toEqual([ref("skill", "abw", "edit")]);
  });
});

describe("A1.2 opencode skill tool", () => {
  test("skill{name} is a by-name call", async () => {
    expect(await tool("skill", { name: "debugging" })).toEqual([ref("any", "debugging", "called")]);
  });
});

describe("skill_manage, view_file, read_multiple_files", () => {
  test("skill_manage by name -> edit of that skill", async () => {
    for (const action of ["create", "patch", "edit", "delete"]) {
      expect(await tool("skill_manage", { action, name: "abw" })).toEqual([ref("skill", "abw", "edit")]);
    }
  });
  test("view_file -> read", async () => {
    expect(await tool("view_file", { AbsolutePath: skillPath("abw"), StartLine: 1, EndLine: 80 })).toEqual([read("abw")]);
    expect(await tool("view_file", { Path: cmdPath("abw-remote") })).toEqual([read("abw-remote", "cmd")]);
  });
  test("read_multiple_files -> one read per path; other files are no use", async () => {
    const paths = [skillPath("abw"), cmdPath("spb-plan"), "/tmp/notes.md"];
    expect(await tool("read_multiple_files", { paths })).toEqual(sortRefs([read("abw"), read("spb-plan", "cmd")]));
  });
  test("read_multiple_files with 11 items -> all scan", async () => {
    const names = Array.from({ length: 11 }, (_, i) => `s${String(i).padStart(2, "0")}`);
    const got = await tool("read_multiple_files", { paths: names.map((n) => skillPath(n)) });
    expect(got).toEqual(names.map((n) => ref("skill", n, "scan")));
  });
});

describe("file tools (D2)", () => {
  test("cmd files: pi prompts, cli-agent-cmd cmds/pi, codex prompts", async () => {
    for (const path of [`${PROMPTS}/spb-plan.md`, "/x/cli-agent-cmd/cmds/pi/spb-plan.md", `${HOME}/.codex/prompts/spb-plan.md`]) {
      expect(await tool("Read", { file_path: path })).toEqual([read("spb-plan", "cmd")]);
    }
  });
  test("nested or _ prompt files and other files are no use", async () => {
    for (const path of [
      `${PROMPTS}/_agent/verifier.md`,
      `${PROMPTS}/_private.md`,
      "/x/cli-agent-cmd/cmds/pi/_references/illustrate/kinds.md",
      `${HOME}/.agents/skills/abw/references/notes.md`,
      `${HOME}/docs/spb-plan.md`,
    ]) {
      expect(await tool("Read", { file_path: path })).toEqual([]);
    }
  });
  const skills: [string, string][] = [
    [`${HOME}/.agents/skills/abw/SKILL.md`, "abw"],
    [`${HOME}/.cache/cmd-pallet/skills-repo/skills/active/abw/SKILL.md`, "abw"],
    [`${HOME}/repo/skills/disable/old-one/SKILL.md`, "old-one"],
    [`${HOME}/.agents/skills/debugging/references/y/SKILL.md`, "debugging"],
    [`${HOME}/.hermes/skills/devops/nomad/SKILL.md`, "nomad"],
    [`${HOME}/.codex/skills/.system/imagegen/SKILL.md`, "imagegen"],
    [`${HOME}/.agents/skills/synced/u1/pdf-kit/SKILL.md`, "pdf-kit"],
  ];
  for (const [path, name] of skills) {
    test(`skill name of ${path.slice(HOME.length)}`, async () => {
      expect(await tool("Read", { file_path: path })).toEqual([read(name)]);
    });
  }
  test("every harness path key", async () => {
    const path = skillPath("abw");
    const calls: [string, Record<string, unknown>][] = [
      ["read", { path }],
      ["read_file", { Path: path }],
      ["read_file", { path }],
      ["read", { filePath: path }],
      ["read_file", { target_file: path }],
    ];
    for (const [name, input] of calls) expect(await tool(name, input)).toEqual([read("abw")]);
  });
  test("brace lists expand", async () => {
    expect(await bash(`cat ${HOME}/.agents/skills/{abw,debugging}/SKILL.md`)).toEqual(sortRefs([read("abw"), read("debugging")]));
    expect(await bash(`cat ${PROMPTS}/{spb-plan,abw-remote}.md`)).toEqual(sortRefs([read("abw-remote", "cmd"), read("spb-plan", "cmd")]));
  });
  test("write tools -> edit", async () => {
    const path = skillPath("abw");
    const calls: [string, Record<string, unknown>][] = [
      ["Edit", { file_path: path, old_string: "a", new_string: "b" }],
      ["Write", { file_path: path, content: "x" }],
      ["MultiEdit", { file_path: path, edits: [] }],
      ["edit", { path }],
      ["edit_file", { Path: path, Target: "a", Replacement: "b" }],
      ["write_file", { path, content: "x" }],
    ];
    for (const [name, input] of calls) expect(await tool(name, input)).toEqual([ref("skill", "abw", "edit")]);
  });
  test("only path arguments and patch headers count, never file content", async () => {
    expect(await tool("Write", { file_path: "/tmp/notes.md", content: `see ${skillPath("noise")}` })).toEqual([]);
    expect(await tool("patch", { mode: "replace", path: cmdPath("abw-remote"), old_string: `cat ${skillPath("noise")}`, new_string: "x" })).toEqual([
      ref("cmd", "abw-remote", "edit"),
    ]);
    const patch = [
      "*** Begin Patch",
      `*** Update File: ${cmdPath("abw-remote")}`,
      "@@",
      `-cat ${skillPath("noise")}`,
      "+b",
      "*** End Patch",
    ].join("\n");
    expect(await tool("apply_patch", patch)).toEqual([ref("cmd", "abw-remote", "edit")]);
  });
});

describe("shell (D3)", () => {
  const P = `${PROMPTS}/spb-plan.md`;
  const want = [read("spb-plan", "cmd")];

  test("read commands", async () => {
    for (const command of [
      `cat ${P}`,
      `bat ${P}`,
      `head -40 ${P}`,
      `tail -n 5 ${P}`,
      `less ${P}`,
      `nl ${P}`,
      `awk 'NR<20' ${P}`,
      `sed -n '1,80p' ${P}`,
    ]) {
      expect([command, await bash(command)]).toEqual([command, want]);
    }
  });
  test("prefixes before the command word", async () => {
    for (const command of [
      `sudo cat ${P}`,
      `timeout 30 cat ${P}`,
      `LC_ALL=C cat ${P}`,
      `if cat ${P}; then echo ok; fi`,
      `for i in 1; do cat ${P}; done`,
      `(cat ${P})`,
      `true && cat ${P}`,
      `false || head ${P}`,
      `echo x; cat ${P} | wc -l`,
      `echo x\ncat ${P}`,
    ]) {
      expect([command, await bash(command)]).toEqual([command, want]);
    }
  });
  test("commands that do not open the file for reading -> nothing", async () => {
    for (const command of [
      `rg foo ${P}`,
      `ls ${P}`,
      `ls ${HOME}/.agents/skills/abw/SKILL.md`,
      `git add ${P}`,
      `grep -n x ${P}`,
      `wc -l ${P}`,
      `cp ${P} /tmp/x.md`,
      `echo "cat ${P}"`,
      `sed 's/a/b/' ${P}`,
    ]) {
      expect([command, await bash(command)]).toEqual([command, []]);
    }
  });
  test("sed -i -> edit", async () => {
    expect(await bash(`sed -i 's/a/b/' ${P}`)).toEqual([ref("cmd", "spb-plan", "edit")]);
  });
  test("simple variable assignment is substituted", async () => {
    expect(await bash("P=~/.pi/agent/prompts; cat $P/spb-plan.md")).toEqual(want);
  });
  test("cd into the prompts dir, then a bare file name", async () => {
    expect(await bash("cd ~/.pi/agent/prompts && cat spb-plan.md")).toEqual(want);
    expect(await bash("cd /tmp && cat spb-plan.md")).toEqual([]);
  });
  test("every shell tool name and command key", async () => {
    for (const name of ["Bash", "bash", "shell", "exec_command", "terminal", "run_command", "run_terminal_command", "local_shell", "Monitor"]) {
      expect([name, await tool(name, { command: `cat ${P}` })]).toEqual([name, want]);
    }
    expect(await tool("exec_command", { cmd: `cat ${P}` })).toEqual(want);
    expect(await tool("run_command", { CommandLine: `cat ${P}` })).toEqual(want);
    expect(await tool("shell", { command: ["cat", P] })).toEqual(want);
  });
});

describe("shell argv with a `bash -lc` wrapper (D3)", () => {
  const P = cmdPath("spb-plan");
  const argv = (script: string) => tool("shell", { command: ["bash", "-lc", script] });

  test("the script after -lc is looked at", async () => {
    expect(await argv(`cat ${P}`)).toEqual([read("spb-plan", "cmd")]);
    expect(await argv(`cd /tmp && head -20 ${P}`)).toEqual([read("spb-plan", "cmd")]);
    expect(await argv(`sed -i 's/a/b/' ${P}`)).toEqual([ref("cmd", "spb-plan", "edit")]);
  });
  test("a script that does not read the file gives nothing", async () => {
    expect(await argv(`rg foo ${P}`)).toEqual([]);
    expect(await argv(`ls ${P}`)).toEqual([]);
  });
});

describe("codex exec JavaScript (D3)", () => {
  const P = skillPath("abw");
  const exec = (js: string) => tool("exec", js);
  const forms: [string, string][] = [
    ["double quotes", `const r = await tools.exec_command({cmd:"cat ${P}"});\ntext(r.output);`],
    ["single quotes", `const r = await tools.exec_command({cmd:'cat ${P}'});\ntext(r.output);`],
    ["template string", `const r = await tools.exec_command({cmd:\`cat ${P}\`, max_output_tokens: 2000});\ntext(r.output);`],
    ["shorthand {cmd}", `const cmd = "cat ${P}";\nconst r = await tools.exec_command({cmd, max_output_tokens: 2000});\ntext(r.output);`],
  ];
  for (const [name, js] of forms) {
    test(name, async () => {
      expect(await exec(js)).toEqual([read("abw")]);
    });
  }
  test("no literal cmd (helper variable over a list) -> every string literal is looked at", async () => {
    const js = `for (const c of ["cat ${P}", 'head -5 ${skillPath("debugging")}']) { await tools.exec_command({cmd: c}); }`;
    expect(await exec(js)).toEqual(sortRefs([read("abw"), read("debugging")]));
  });
  test("with a literal cmd the other strings are not looked at", async () => {
    const js = `await tools.exec_command({cmd:"cat ${P}"});\ntext("cat ${skillPath("noise")}");`;
    expect(await exec(js)).toEqual([read("abw")]);
  });
  test("every tools call is unwrapped", async () => {
    const js = [
      `await tools.exec_command({cmd:"cat ${P}"});`,
      `await tools.mcp__cmd_pallet__cmd_get({name:'spb-plan'});`,
      `await tools.mcp__cmd_pallet__cmd_palette({subaction:\`run\`, name:"abw-remote"});`,
      `await tools.read_file({path:"${skillPath("debugging")}"});`,
    ].join("\n");
    expect(await exec(js)).toEqual(
      sortRefs([read("abw"), ref("any", "abw-remote", "called"), read("debugging"), ref("any", "spb-plan", "called")]),
    );
  });
});

describe("scan limit (D4)", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `s${String(i).padStart(2, "0")}`);
  const cat = (n: number) => `cat ${names(n).map((s) => skillPath(s)).join(" ")}`;
  const all = (n: number, how: UseHow) => names(n).map((s) => ref("skill", s, how));

  test("10 items in one call -> all read", async () => {
    expect(await bash(cat(10))).toEqual(all(10, "read"));
  });
  test("11 items in one call -> all scan", async () => {
    expect(await bash(cat(11))).toEqual(all(11, "scan"));
  });
  test("11 items by brace list -> all scan", async () => {
    expect(await bash(`head -3 ${HOME}/.agents/skills/{${names(11).join(",")}}/SKILL.md`)).toEqual(all(11, "scan"));
  });
});

describe("hook marker (detectInjected)", () => {
  test("block with a second READ location -> exactly 1 ref; closing tag is no use", async () => {
    const block = markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:", [
      `<location> ${cmdPath("escalate-context")} (READ by escalate-context)`,
    ]);
    expect(await injected(block)).toEqual([ref("cmd", "escalate-context", "typed")]);
  });
  test("`skill/abw` marker on a SKILL.md path -> skill", async () => {
    expect(await injected(markerBlock("skill/abw", skillPath("abw"), "skill/<n>"))).toEqual([ref("skill", "abw", "typed")]);
  });
  test("kind follows the path: SKILL.md = skill, else cmd", async () => {
    expect(await injected(markerBlock("abw", skillPath("abw"), ":cli-skill-abw:"))).toEqual([ref("skill", "abw", "typed")]);
  });
  test("one ref per marker", async () => {
    const text = `${markerBlock("spb-plan", cmdPath("spb-plan"))}\n\n${markerBlock("abw-remote", cmdPath("abw-remote"))}`;
    expect(await injected(text)).toEqual(sortRefs([ref("cmd", "abw-remote", "typed"), ref("cmd", "spb-plan", "typed")]));
  });
  test("a tag without the location line, or a _ name, is no use", async () => {
    expect(await injected("The hook writes <auto-injected-cmd-pallet-content: spb-plan> around the file.")).toEqual([]);
    expect(await injected(markerBlock("pi:_references:plan:x", cmdPath("x")))).toEqual([]);
  });
});

describe("typed text (D8)", () => {
  const forms: [string, UseRef][] = [
    [slashCommand("spb-plan", "do it"), ref("any", "spb-plan", "typed", false)],
    ["please :cmd-pallet-spb-plan: now", ref("cmd", "spb-plan", "typed", true)],
    ["use :cli-skill-abw: here", ref("skill", "abw", "typed", true)],
    ["run cmd-pallet/spb-plan on it", ref("cmd", "spb-plan", "typed", true)],
    ["load skill/abw first", ref("skill", "abw", "typed", true)],
    ["/spb-plan do it", ref("any", "spb-plan", "typed", false)],
    ["first line\n  /spb-plan do it", ref("any", "spb-plan", "typed", false)],
    ["/pi:spb-plan", ref("cmd", "spb-plan", "typed", false)],
    ["<command-name>/abw</command-name>", ref("any", "abw", "typed", false)],
    ["/pi:help", ref("cmd", "help", "typed", false)],
    ["<command-name>/pi:help</command-name>", ref("cmd", "help", "typed", false)],
    [":cmd-pallet-wkf__cheering:", ref("cmd", "wkf__cheering", "typed", true)],
  ];
  for (const [text, want] of forms) {
    test(JSON.stringify(text), async () => {
      expect(await typed(text)).toEqual([want]);
    });
  }

  test("harness built-ins are skipped for <command-name> and leading /", async () => {
    for (const name of ["help", "clear", "compact", "model", "status", "resume", "plugin", "reload-plugins", "new", "fork"]) {
      expect([name, await typed(`/${name} x`)]).toEqual([name, []]);
      expect([name, await typed(slashCommand(name))]).toEqual([name, []]);
    }
  });

  test("no phrases, no mid-line slash, no paths", async () => {
    for (const text of [
      "use cmd pallet spb plan",
      "then type /spb-plan to run it",
      "/home/nobody/file.txt is the path",
      "open /x/skill/abw",
      "plain words",
    ]) {
      expect([text, await typed(text)]).toEqual([text, []]);
    }
  });

  test("backticked, fenced, slack-context and injected background text", async () => {
    for (const text of [
      "type `:cmd-pallet-spb-plan:` to start",
      "see `skill/abw` and `cmd-pallet/spb-plan`",
      "```\n/spb-plan\n:cli-skill-abw:\n```",
      "[slack-context v1 thread]\n:cmd-pallet-old-one:\n/old-two\n[end slack-context]",
      "# AGENTS.md instructions for /x\n:cmd-pallet-spb-plan:",
      "<environment_context>\n:cmd-pallet-spb-plan:\n</environment_context>",
      "<user_instructions>\n:cmd-pallet-spb-plan:",
      "<system-reminder>\n:cmd-pallet-spb-plan:\n</system-reminder>",
      "<task-notification>\n:cmd-pallet-spb-plan:\n</task-notification>",
    ]) {
      expect([text, await typed(text)]).toEqual([text, []]);
    }
  });

  test("words after the slack-context block count", async () => {
    expect(await typed("[slack-context v1]\n:cmd-pallet-old-one:\n[end slack-context]\n:cmd-pallet-spb-plan:")).toEqual([
      ref("cmd", "spb-plan", "typed", true),
    ]);
  });

  test("with `[current message` only the part after it counts", async () => {
    expect(await typed("earlier :cmd-pallet-old-one:\n[current message from someone]\n:cmd-pallet-spb-plan:")).toEqual([
      ref("cmd", "spb-plan", "typed", true),
    ]);
  });
});

describe("BN-141 discovery & load episode tracking", () => {
  const boxes: ReturnType<typeof sandbox>[] = [];
  afterEach(() => {
    while (boxes.length) boxes.pop()!.done();
  });

  test("isDiscoveryCall detects cmd_palette (search/list), cmd_search, cmd_list and rejects non-discovery calls", async () => {
    const { isDiscoveryCall } = await mod();
    expect(typeof isDiscoveryCall).toBe("function");
    expect(isDiscoveryCall("cmd_palette", { subaction: "search", query: "spb" })).toBe(true);
    expect(isDiscoveryCall("cmd_palette", { subaction: "list" })).toBe(true);
    expect(isDiscoveryCall("mcp__cmd-pallet__cmd_palette", { action: "search", query: "spb" })).toBe(true);
    expect(isDiscoveryCall("cmd_search", { query: "spb" })).toBe(true);
    expect(isDiscoveryCall("mcp__cmd-pallet__cmd_search", { query: "spb" })).toBe(true);
    expect(isDiscoveryCall("cmd_list", {})).toBe(true);
    expect(isDiscoveryCall("mcp__cmd-pallet__cmd_list", {})).toBe(true);

    expect(isDiscoveryCall("cmd_palette", { subaction: "read", name: "spb-plan" })).toBe(false);
    expect(isDiscoveryCall("cmd_palette", { subaction: "run", name: "spb-plan" })).toBe(false);
    expect(isDiscoveryCall("cmd_get", { name: "spb-plan" })).toBe(false);
    expect(isDiscoveryCall("Read", { file_path: skillPath("abw") })).toBe(false);
  });

  test("attaches loadCalls, loadMs, loadTokens when discovery calls precede called/read within 120s, and ignores >120s", async () => {
    const box = sandbox();
    boxes.push(box);
    const piDir = join(box.home, ".pi", "agent", "sessions");
    const dbPath = join(box.root, "uses.sqlite");
    const t0 = "2026-12-20T10:00:00.000Z";
    const t1 = "2026-12-20T10:00:01.500Z";
    const t2 = "2026-12-20T10:00:02.500Z"; // +2500ms from t0
    const t3 = "2026-12-20T10:03:00.000Z"; // +180s (>120s from t0)
    const t4 = "2026-12-20T10:06:00.000Z"; // +180s from t3 (>120s)

    writeJsonl(join(piDir, "s1.jsonl"), [
      { type: "session", id: "s1", cwd: "/nonexistent-oas/proj-alpha" },
      { type: "message", timestamp: t0, message: { role: "assistant", content: [{ type: "toolCall", name: "cmd_palette", arguments: { subaction: "search", query: "spb" } }] } },
      { type: "message", timestamp: t1, message: { role: "assistant", content: [{ type: "toolCall", name: "cmd_list", arguments: {} }] } },
      { type: "message", timestamp: t2, message: { role: "assistant", content: [{ type: "toolCall", name: "cmd_get", arguments: { name: "spb-plan" } }] } },
      { type: "message", timestamp: t3, message: { role: "assistant", content: [{ type: "toolCall", name: "cmd_search", arguments: { query: "abw" } }] } },
      { type: "message", timestamp: t4, message: { role: "assistant", content: [{ type: "toolCall", name: "Read", arguments: { path: skillPath("abw") } }] } },
    ]);

    const { openUseLedger } = await load("uses/ledger");
    const { readPi } = await load("uses/readers-jsonl");
    const ledger = openUseLedger(dbPath);
    readPi({ agent: "pi", alias: "main", root: piDir }, "2026-12-01T00:00:00.000Z", ledger);
    const events = ledger.events(...ALL_TIME) as Array<{ name: string; loadCalls?: number; loadMs?: number; loadTokens?: number }>;
    ledger.close();

    const spb = events.find((e) => e.name === "spb-plan");
    expect(spb).toBeDefined();
    expect(spb!.loadCalls).toBeGreaterThanOrEqual(2);
    expect(spb!.loadMs).toBe(2500);
    expect(spb!.loadTokens).toBeGreaterThan(0);

    const abw = events.find((e) => e.name === "abw");
    expect(abw).toBeDefined();
    expect(abw!.loadMs ?? 0).toBe(0);
  });
});
