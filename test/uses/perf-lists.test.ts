/**
 * RED T1: src/uses/perf-lists.ts, sizes of the always-present list (R14). Invented names and descriptions.
 * `chars` may count the newline of a line or not: both readings are accepted.
 */
import { describe, expect, test } from "bun:test";
import type { Size } from "../../src/uses/perf-types";
import { load } from "./fixtures";
import { sizeRange } from "./perf-fixtures";

const mod = () => load("uses/perf-lists");
const ZERO = { lines: 0, chars: 0 };

function sized(got: Size, lines: string[]): void {
  const [min, max] = sizeRange(lines);
  expect(got.lines).toBe(lines.length);
  expect(got.chars).toBeGreaterThanOrEqual(min);
  expect(got.chars).toBeLessThanOrEqual(max);
}

describe("claudeList (R14)", () => {
  const cmd = ["- pi:spb-plan: Plan a change", "- pi:cmds__cmd-creation: Make a command", "- pi:no-description"];
  const ref = [
    "- pi:_references:plan:_gotcha-code: Notes on code",
    "- pi:_script:disk:run: A script",
    "- pi:_version-note.2026-07-03: Starts with an underscore",
    "- pi:illustrate-context:intention: Has a further colon",
  ];
  const skill = ["- debugging: Find the root cause", "- superpowers:writing-plans: Write a plan", "- keybindings-help"];

  test("R14: `pi:x` = cmd; `pi:_…` and `pi:a:b` = ref; all other lines = skill", async () => {
    const got = (await mod()).claudeList([cmd[0], ref[0], skill[0], cmd[1], ref[1], skill[1], ref[2], cmd[2], ref[3], skill[2]].join("\n"));
    sized(got.cmd, cmd);
    sized(got.ref, ref);
    sized(got.skill, skill);
  });

  test("R14: an empty listing has no lines", async () => {
    expect((await mod()).claudeList("")).toEqual({ cmd: ZERO, ref: ZERO, skill: ZERO });
  });
});

describe("codexList (R14)", () => {
  const lines = [
    "- abw: Drive a browser. (file: r0/abw/SKILL.md)",
    "- debugging: Find the root cause. (file: r0/debugging/SKILL.md)",
    "- pi:spb-plan: A command read as a skill. (file: r0/spb-plan/SKILL.md)",
  ];
  const text = [
    "<skills_instructions>",
    "## Skills",
    "A skill is a set of local instructions.",
    "### Available skills",
    ...lines,
    "### How to use skills",
    "- Discovery: this line is not a skill",
    "</skills_instructions>",
  ].join("\n");

  test("R14: the lines of `### Available skills` are skills, also `pi:` ones", async () => {
    const got = (await mod()).codexList(text)!;
    expect([got.cmd, got.ref]).toEqual([ZERO, ZERO]);
    sized(got.skill, lines);
  });

  test("R14: a text without that heading has no list", async () => {
    const { codexList } = await mod();
    expect(codexList('Read the "### Available skills" list before you answer.')).toBeNull();
    expect(codexList("# AGENTS.md instructions\n- abw: x")).toBeNull();
  });
});

describe("hermesList (R14)", () => {
  const block = [
    "  devops: Infrastructure skills",
    "    - nomad: Run jobs",
    "    - consul",
    "  web:",
    "    - abw: Drive a browser",
  ];
  const prompt = ["You are a helper.", "<available_skills>", ...block, "</available_skills>", "- not: a skill line"].join("\n");

  test("R14: every line inside <available_skills> is a skill line", async () => {
    const got = (await mod()).hermesList(prompt)!;
    expect([got.cmd, got.ref]).toEqual([ZERO, ZERO]);
    sized(got.skill, block);
  });

  test("R14: a prompt without the block has no list", async () => {
    expect((await mod()).hermesList("You are a helper.\n- abw: x")).toBeNull();
  });
});
