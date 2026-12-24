/**
 * RED: plan Amendment A3, report side of the reader rules: A3.2b (agy copy of a skill), and the two text lines of
 * A3.1b / A3.2. Modules: src/uses/{detect,report}.ts, src/cli/skills.ts.
 */
import { describe, expect, test } from "bun:test";
import type { CatalogEntry, ItemKind, SkillsReport, UseRef, UsesPayload } from "../../../src/uses/types";
import { NOW, WINDOW, at, load, use } from "../fixtures";

const entry = (kind: ItemKind, name: string): CatalogEntry => ({
  kind, name, description: `does ${name}`, family: null, legacy: false, addedAt: "2026-09-01T00:00:00.000Z",
  formerNames: [], path: `/nonexistent-oas/${kind}/${name}.md`,
});
const AGY_COPY = "/nonexistent-oas/.gemini/agy-cmd-skills/wear-hats/SKILL.md";
const HOSTNAME = "bhd-main4";

const payload = (refs: UseRef[]): UsesPayload => ({
  host: HOSTNAME,
  window: WINDOW,
  events: refs.map((r) => use({ agent: "antigravity", alias: "antigravity-cli", ...r })),
  sources: [],
  links: [],
});

/** [kind, name, sessions] of every item, and the unlisted names, for one agy session with these refs. */
async function counted(refs: UseRef[], catalog: CatalogEntry[]) {
  const { buildSkillsReport } = await load("uses/report");
  const r: SkillsReport = buildSkillsReport({
    payloads: [payload(refs)], offline: [], catalog, window: WINDOW, generatedAt: NOW.toISOString(),
  });
  return {
    items: r.items.map((i) => [i.kind, i.name, i.sessions]),
    rows: r.rows.map((row) => [row.kind, row.name, row.read]),
    unlisted: r.unlisted.map((u) => u.name),
  };
}
const readCopy = async (): Promise<UseRef[]> => (await load("uses/detect")).detectToolUse("view_file", { AbsolutePath: AGY_COPY });

describe("A3.2b a read of a cmd path whose name is only a skill counts for the skill", () => {
  test("agy generated copy of a skill", async () => {
    expect(await counted(await readCopy(), [entry("skill", "wear-hats")])).toEqual({
      items: [["skill", "wear-hats", 1]], rows: [["skill", "wear-hats", 1]], unlisted: [],
    });
  });

  test("the typed cmd form does not count for the skill", async () => {
    const refs = (await load("uses/detect")).detectTyped(":cmd-pallet-wear-hats: verify");
    expect(await counted(refs, [entry("skill", "wear-hats")])).toEqual({
      items: [["skill", "wear-hats", 0]], rows: [], unlisted: ["wear-hats"],
    });
  });

  test("a name that is a cmd too stays with the cmd", async () => {
    const r = await counted(await readCopy(), [entry("cmd", "wear-hats"), entry("skill", "wear-hats")]);
    expect(r.rows).toEqual([["cmd", "wear-hats", 1]]);
  });
});

async function output(format: "text" | "json", typedOldest: string | null, savedAt?: string): Promise<string> {
  const { runSkills } = await load("cli/skills");
  const data = {
    host: HOSTNAME,
    window: WINDOW,
    events: [],
    sources: [{ host: HOSTNAME, source: "claude:main", oldest: at(0), typedOldest, events: 0, failed: null }],
    links: [],
  };
  let out = "";
  const code = await runSkills(
    { format },
    { out: (s: string) => (out += s), err: () => {} },
    {
      now: NOW,
      catalog: [],
      collect: async () => ({ payloads: [data], offline: savedAt ? [{ name: "bhd-main2", error: "timeout", savedAt }] : [] }),
    },
  );
  expect(code).toBe(0);
  return out;
}

describe("A3.1b / A3.2 report text", () => {
  test("typedOldest is in the JSON report and reads `typed prompts since` in text", async () => {
    const since = "2026-07-24T00:00:00.000Z";
    expect(JSON.parse(await output("json", since)).sources[0].typedOldest).toBe(since);
    expect(await output("text", since)).toContain("typed prompts since 2026-07-24");
    expect(await output("text", null)).not.toContain("typed prompts since");
  });

  test("a stale host: `its records end at` the savedAt date", async () => {
    const out = await output("text", null, "2026-12-22T08:00:00.000Z");
    expect(out).toContain("bhd-main2");
    expect(out).toContain("its records end at 2026-12-22");
  });
});
