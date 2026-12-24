/**
 * RED [U1][U3]: `oas skills`. Modules: src/cli/skills.ts and the dispatch in bin/oas.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CatalogEntry, ItemKind, SkillsReport, UsesPayload } from "../../src/uses/types";
import { NOW, PROMPT, SECRET, WINDOW, at, load, sandbox, touch, writeJsonl } from "./fixtures";
import { CLAUDE_SID, claudeProjectDir, claudeTool, claudeUser, seedClaude, seedHermes, slackLinks } from "./stores";

let root: string;
let home: string;
let done: () => void;
beforeEach(() => ({ root, home, done } = sandbox()));
afterEach(() => done());

type Argv = Record<string, string | number | boolean>;

const entry = (kind: ItemKind, name: string): CatalogEntry => ({
  kind, name, description: `does ${name}`, family: null, legacy: false, addedAt: "2026-09-01T00:00:00.000Z",
  formerNames: [], path: `/nonexistent-oas/${kind}/${name}.md`,
});
const CATALOG = [entry("cmd", "spb-plan"), entry("cmd", "never-one"), entry("skill", "abw")];

const PAYLOAD: UsesPayload = {
  host: "bhd-main4",
  window: WINDOW,
  events: [
    { host: "bhd-main4", agent: "claude", alias: "main", sessionId: "s1", ts: at(0), project: "proj-alpha", kind: "cmd", name: "spb-plan", how: "typed", loose: false },
  ],
  sources: [{ host: "bhd-main4", source: "claude:main", oldest: "2026-11-28T00:00:00.000Z", typedOldest: null, events: 1, failed: null }],
  links: [],
};

async function run(argv: Argv, deps: Record<string, unknown> = {}) {
  const { runSkills } = await load("cli/skills");
  let out = "";
  let err = "";
  const windows: unknown[] = [];
  const code: number = await runSkills(
    argv,
    { out: (s: string) => (out += s), err: (s: string) => (err += s) },
    {
      now: NOW,
      catalog: CATALOG,
      collect: async (window: unknown) => (windows.push(window), { payloads: [PAYLOAD], offline: [] }),
      ...deps,
    },
  );
  return { code, out, err, windows };
}

describe("runSkills", () => {
  test("default window = the last 45 days; JSON report on stdout", async () => {
    const r = await run({});
    expect(r.code).toBe(0);
    expect(r.windows).toEqual([WINDOW]);
    const report: SkillsReport = JSON.parse(r.out);
    expect(report.window).toEqual(WINDOW);
    expect(report.generatedAt).toBe(NOW.toISOString());
    expect(report.items.map((i) => [i.name, i.status])).toEqual([["spb-plan", "rare"], ["abw", "never"], ["never-one", "never"]]);
  });

  test("--since / --until set the window", async () => {
    const r = await run({ since: "7d", until: "2026-12-23T00:00:00Z" });
    expect(r.windows).toEqual([{ since: "2026-12-17T12:00:00.000Z", until: "2026-12-23T00:00:00.000Z" }]);
  });

  test("--status never", async () => {
    const r = await run({ status: "never" });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).items.map((i: { name: string }) => i.name)).toEqual(["abw", "never-one"]);
  });

  test("--kind skill", async () => {
    const r = await run({ kind: "skill" });
    expect(JSON.parse(r.out).items.map((i: { name: string }) => i.name)).toEqual(["abw"]);
  });

  const bad: [string, Argv, RegExp][] = [
    ["unknown flag", { "no-such-flag": true }, /no-such-flag/],
    ["unknown --kind", { kind: "plugin" }, /plugin/],
    ["unknown --status", { status: "sometimes" }, /sometimes/],
    ["unknown --format", { format: "yaml" }, /yaml/],
    ["bad --since", { since: "yesterweek" }, /yesterweek/],
    ["--kind without a value", { kind: true }, /kind/],
  ];
  for (const [name, argv, token] of bad) {
    test(`${name} -> exit 2 naming it, nothing collected`, async () => {
      const r = await run(argv);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(token);
      expect(r.out).toBe("");
      expect(r.windows).toEqual([]);
    });
  }

  test("--format events --local-only prints the local UsesPayload", async () => {
    const r = await run({ format: "events", "local-only": true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(PAYLOAD);
  });

  test("text: items, then the oldest record per source and every offline machine", async () => {
    const collect = async () => ({ payloads: [PAYLOAD], offline: [{ name: "bhd-pad1", error: "no route" }] });
    const r = await run({ format: "text" }, { collect });
    expect(r.code).toBe(0);
    for (const name of ["spb-plan", "never-one", "abw"]) expect(r.out).toContain(name);
    const lastItem = Math.max(r.out.indexOf("spb-plan"), r.out.indexOf("never-one"), r.out.indexOf("abw"));
    expect(r.out.lastIndexOf("claude:main")).toBeGreaterThan(lastItem);
    expect(r.out.lastIndexOf("2026-11-28")).toBeGreaterThan(lastItem);
    expect(r.out.lastIndexOf("bhd-pad1")).toBeGreaterThan(lastItem);
  });

  test("a prompt string and a secret of the stores appear in no format and not in the ledger", async () => {
    seedClaude(home);
    seedHermes(home);
    slackLinks(home, [[CLAUDE_SID, "C1", "111.1"]]);
    const leak = writeJsonl(join(claudeProjectDir(join(home, ".claude", "projects")), "s-leak.jsonl"), [
      claudeUser("s-leak", at(0), `:cmd-pallet-spb-plan: ${PROMPT} ${SECRET}`),
      claudeTool("s-leak", at(2), "Bash", { command: `export KEY=${SECRET}; cat /x/skills/abw/SKILL.md # ${PROMPT}`, description: PROMPT }),
      claudeTool("s-leak", at(3), "Skill", { skill: "spb-plan", args: `${PROMPT} ${SECRET}` }),
    ]);
    touch(leak, at(40));
    const { collectLocalUses } = await load("uses/collect");
    const real: UsesPayload = collectLocalUses(home, "bhd-main4", WINDOW);
    expect(real.events.length).toBeGreaterThan(10);
    const collect = async () => ({ payloads: [real], offline: [] });
    for (const format of ["json", "text", "events"]) {
      const r = await run(format === "events" ? { format, "local-only": true } : { format }, { collect });
      expect([format, r.code]).toEqual([format, 0]);
      expect(r.out).not.toBe("");
      for (const text of [r.out, r.err]) {
        expect(text).not.toContain(PROMPT);
        expect(text).not.toContain(SECRET);
      }
    }
    const ledger = join(home, ".local", "share", "oas", "uses.sqlite");
    for (const file of [ledger, `${ledger}-wal`]) {
      let bytes = "";
      try {
        bytes = readFileSync(file, "latin1");
      } catch {
        if (file === ledger) throw new Error("no ledger file");
      }
      expect(bytes).not.toContain(PROMPT);
      expect(bytes).not.toContain(SECRET);
    }
  });
});

describe("bin/oas skills", () => {
  test("is dispatched: an unknown flag exits 2 and is named", () => {
    const bin = join(import.meta.dir, "..", "..", "bin", "oas");
    const p = Bun.spawnSync([process.execPath, bin, "skills", "--no-such-flag"], {
      cwd: root,
      env: { PATH: process.env.PATH!, HOME: home, OAS_NO_HOSTS: "1" },
    });
    expect(p.stderr.toString()).toContain("no-such-flag");
    expect(p.exitCode).toBe(2);
  });
});
