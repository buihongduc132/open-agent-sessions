/**
 * RED: plan Amendment A2, detection rules A2.1, A2.2, A2.4, A2.7 (result of the independent cross-check).
 * Modules: src/uses/{detect,types}.ts. Also Amendment A3.3 (room bot text) and the rules version of A3.
 */
import { describe, expect, test } from "bun:test";
import { USES_RULES_VERSION, type UseHow, type UseRef } from "../../../src/uses/types";
import { cmdPath, load, ref, skillPath, sortRefs } from "../fixtures";
import { slashCommand } from "../stores";

const HOME = "/nonexistent-oas";
const SK = `${HOME}/.agents/skills`;
const PROMPTS = `${HOME}/.pi/agent/prompts`;

const tool = async (name: string, input: unknown): Promise<UseRef[]> => sortRefs((await load("uses/detect")).detectToolUse(name, input));
const bash = (command: string) => tool("Bash", { command });
const typed = async (text: string): Promise<UseRef[]> => sortRefs((await load("uses/detect")).detectTyped(text));
const skills = (names: string[], how: UseHow = "read") => sortRefs(names.map((n) => ref("skill", n, how)));
const cmds = (names: string[], how: UseHow = "read") => sortRefs(names.map((n) => ref("cmd", n, how)));
/** `for s in <words>; do cat <skills>/$s/SKILL.md; done` */
const catLoop = (words: string) => `for s in ${words}; do cat ${SK}/$s/SKILL.md; done`;
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `s${String(i).padStart(2, "0")}`);

describe("A2.1 shell for loops", () => {
  const both = skills(["abw", "debugging"]);

  const forms: [string, string][] = [
    ["with `;`", catLoop("abw debugging")],
    ["with `${s}`", `for s in abw debugging; do cat ${SK}/\${s}/SKILL.md; done`],
    ["with newlines", `for s in abw debugging\ndo\n  cat ${SK}/$s/SKILL.md\ndone`],
    ["with `; do` then newlines", `for s in abw debugging; do\n  echo "== $s"\n  cat ${SK}/$s/SKILL.md | head -20\ndone`],
    ["assignment in the body", `for s in abw debugging; do p=${SK}/$s/SKILL.md; head -9 "$p"; done`],
    ["`[ -f $f ] && sed -n`", `for s in abw debugging; do f=${SK}/$s/SKILL.md; [ -f $f ] && sed -n '1,20p' $f; done`],
    ["assignment before the loop", `B=${SK}; for s in abw debugging; do cat $B/$s/SKILL.md; done`],
    ["brace expansion in the words", catLoop("{abw,debugging}")],
    ["brace expansion of whole paths", `for f in ${SK}/{abw,debugging}/SKILL.md; do [ -f $f ] && sed -n 1,5p $f; done`],
  ];
  for (const [name, command] of forms) {
    test(name, async () => {
      expect(await bash(command)).toEqual(both);
    });
  }

  test("words after substitution", async () => {
    const command = `D=${PROMPTS}; for f in $D/spb-plan.md $D/abw-remote.md; do cat "$f"; done`;
    expect(await bash(command)).toEqual(cmds(["spb-plan", "abw-remote"]));
  });
  test("prompt files by name", async () => {
    const command = `for n in spb-plan abw-remote; do cat ${PROMPTS}/$n.md; done`;
    expect(await bash(command)).toEqual(cmds(["spb-plan", "abw-remote"]));
  });
  test("a nested name counts for the top skill", async () => {
    expect(await bash(catLoop("abw planning/references/x"))).toEqual(skills(["abw", "planning"]));
  });
  test("sed -i in a loop -> edit", async () => {
    const command = `for s in abw debugging; do sed -i 's/a/b/' ${SK}/$s/SKILL.md; done`;
    expect(await bash(command)).toEqual(skills(["abw", "debugging"], "edit"));
  });
  test("codex exec: a loop inside cmd", async () => {
    const js = `const r = await tools.exec_command({cmd:"${catLoop("abw debugging")}"});\ntext(r.output);`;
    expect(await tool("exec", js)).toEqual(both);
  });

  const unresolved: [string, string][] = [
    ["unknown variable", "$NOT_SET_ANYWHERE"],
    ["`$(…)`", "$(ls)"],
    ["`$(…)` with a space", "$(cat noise-list)"],
    ["backtick", "`ls`"],
    ["`*`", "noise-*"],
  ];
  for (const [name, word] of unresolved) {
    test(`a word with ${name} is skipped; the other words count`, async () => {
      expect(await bash(catLoop(`${word} abw`))).toEqual(skills(["abw"]));
    });
  }

  test("a loop over a glob, or a body that does not read, gives nothing", async () => {
    expect(await bash(`for f in ${SK}/*/SKILL.md; do cat $f; done`)).toEqual([]);
    expect(await bash(`for s in abw debugging; do ls ${SK}/$s/SKILL.md; done`)).toEqual([]);
    expect(await bash(`for s in abw debugging; do [ -f ${SK}/$s/SKILL.md ] && echo yes; done`)).toEqual([]);
  });

  const repeat = (word: string, n: number) => Array.from({ length: n }, () => word).join(" ");
  test("50 words per loop: the 50th is read, the 51st is not", async () => {
    expect(await bash(catLoop(`${repeat("abw", 49)} debugging`))).toEqual(both);
    expect(await bash(catLoop(`${repeat("abw", 50)} debugging`))).toEqual(skills(["abw"]));
  });
  test("200 body runs per command: the 200th runs, the 201st does not", async () => {
    const full = catLoop(repeat("abw", 50));
    const three = [full, full, full].join("; ");
    expect(await bash(`${three}; ${catLoop(`${repeat("abw", 49)} debugging`)}`)).toEqual(both);
    expect(await bash(`${three}; ${full}; ${catLoop("debugging")}`)).toEqual(skills(["abw"]));
  });

  test("D4 applies after the loop: 10 items -> read, 11 -> all scan", async () => {
    expect(await bash(catLoop(numbered(10).join(" ")))).toEqual(skills(numbered(10)));
    expect(await bash(catLoop(numbered(11).join(" ")))).toEqual(skills(numbered(11), "scan"));
  });
});

describe("A2.2 generated cmd copies", () => {
  const good = [
    `${HOME}/.gemini/agy-cmd-skills/spb-plan/SKILL.md`,
    `${HOME}/.claude/commands/pi/spb-plan.md`,
    `${HOME}/.claude-clipwx/commands/pi/spb-plan.md`,
    `${HOME}/.codex-omni-luna/prompts/spb-plan.md`,
  ];
  for (const path of good) {
    test(`cmd read of ${path.slice(HOME.length)}`, async () => {
      expect(await tool("read_file", { path })).toEqual(cmds(["spb-plan"]));
      expect(await bash(`cat ${path}`)).toEqual(cmds(["spb-plan"]));
    });
  }
  test("near paths are no use", async () => {
    for (const path of [
      `${HOME}/.gemini/agy-cmd-skills/_private/SKILL.md`,
      `${HOME}/.gemini/agy-cmd-skills/spb-plan/notes.md`,
      `${HOME}/.claude/commands/spb-plan.md`,
      `${HOME}/.claude/commands/pi/_private.md`,
      `${HOME}/.claude/commands/pi/_references/spb-plan.md`,
      `${HOME}/.codex-omni-luna/prompts/_private.md`,
      `${HOME}/.codex-omni-luna/notes/spb-plan.md`,
    ]) {
      expect([path, await tool("read_file", { path })]).toEqual([path, []]);
    }
  });
});

describe("A2.4 ssh HOST COMMAND", () => {
  const P = skillPath("abw");
  const commands: [string, string][] = [
    ["quoted command", `ssh bhd-main2 'cat ${P}'`],
    ["`-o X=y` options", `ssh -o ConnectTimeout=5 -o BatchMode=yes bhd-main2 'cat ${P}'`],
    ["options with a value and flags", `ssh -p 2222 -i ~/.ssh/key -T user@bhd-main2 "head -20 ${P}"`],
    ["unquoted command words", `ssh bhd-main2 cat ${P}`],
    ["inside a longer line", `echo go && timeout 30 ssh bhd-main2 'sed -n 1,5p ${P}' | wc -l`],
  ];
  for (const [name, command] of commands) {
    test(name, async () => {
      expect(await bash(command)).toEqual(skills(["abw"]));
    });
  }
  test("the command is read like `bash -c`: segments, cd, sed -i, loops", async () => {
    expect(await bash(`ssh bhd-main2 'cd ~/.pi/agent/prompts && cat spb-plan.md; head ${cmdPath("abw-remote")}'`)).toEqual(
      cmds(["spb-plan", "abw-remote"]),
    );
    expect(await bash(`ssh bhd-main2 "sed -i 's/a/b/' ${P}"`)).toEqual(skills(["abw"], "edit"));
    expect(await bash(`ssh -o X=y bhd-main2 'for s in abw debugging; do cat ${SK}/$s/SKILL.md; done'`)).toEqual(skills(["abw", "debugging"]));
  });
  test("no read command, no command, or a path that is an option value -> nothing", async () => {
    for (const command of [
      `ssh bhd-main2 'rg foo ${P}'`,
      `ssh -o X=y bhd-main2 ls ${P}`,
      "ssh bhd-main2",
      `ssh -i ${P} bhd-main2 uptime`,
      `ssh -F ${P} bhd-main2`,
    ]) {
      expect([command, await bash(command)]).toEqual([command, []]);
    }
  });
});

describe("A2.7 rules version and built-ins", () => {
  test("USES_RULES_VERSION is uses-4 (BN-141)", () => {
    expect(USES_RULES_VERSION as string).toBe("uses-4");
  });
  test("typed /goal and /loop are built-ins", async () => {
    for (const text of ["/goal ship it", "/loop 5m /foo", slashCommand("goal"), slashCommand("loop")]) {
      expect([text, await typed(text)]).toEqual([text, []]);
    }
  });
  test("only the exact built-in names, and only for the slash forms", async () => {
    expect(await typed("/goals now")).toEqual([ref("any", "goals", "typed")]);
    expect(await typed("/loop-check now")).toEqual([ref("any", "loop-check", "typed")]);
    expect(await typed("/pi:loop")).toEqual([ref("cmd", "loop", "typed")]);
    expect(await typed(":cmd-pallet-goal:")).toEqual([ref("cmd", "goal", "typed", true)]);
  });
});

describe("A3.3 room bot text has no typed use; a personal bot keeps the sent() rule", () => {
  const SENT = "Current time when this message was sent: Sunday 20 December 2026 at 10:00\n";
  const ROOM = 'You are Nova, a bot in the room "Harbor" in OpenMausBot.\nRole: invented.\n';
  const HISTORY = "Room history:\n[Orin] :cmd-pallet-spb-plan: go\n/escalate-context\n";

  const room: [string, string][] = [
    ["history, then the send time and a message", `${ROOM}${HISTORY}${SENT}:cmd-pallet-debugging: now`],
    ["a leading /x after the send time", `${ROOM}${SENT}/debugging`],
    ["<command-name> after the send time", `${ROOM}${SENT}<command-name>/debugging</command-name>`],
    ["history only", `${ROOM}${HISTORY}`],
  ];
  for (const [name, text] of room) {
    test(`room: ${name} -> nothing`, async () => {
      expect(await typed(text)).toEqual([]);
    });
  }

  for (const preamble of ["You are Nova, a bot in OpenMausBot.\nRole: invented.\n", "Context from OpenMausBot updated.\n"]) {
    test(`personal bot (${preamble.slice(0, 16)}…): only the text after the send time counts`, async () => {
      const text = `${preamble}/escalate-context\n${SENT}:cmd-pallet-spb-plan: go`;
      expect(await typed(text)).toEqual([ref("cmd", "spb-plan", "typed", true)]);
    });
  }
});
