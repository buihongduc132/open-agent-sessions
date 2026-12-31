/**
 * RED [U3]: the catalog of cmds and skills, with age and former names from git. Module: src/uses/catalog.ts.
 * Every repo here is a temp repo; `remote` is a local bare repo reached over file://.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CatalogEntry, ItemKind } from "../../src/uses/types";
import { load, sandbox, writeText } from "./fixtures";

const D1 = "2026-08-01T12:00:00+00:00";
const D2 = "2026-08-02T12:00:00+00:00";
const D3 = "2026-12-05T12:00:00+00:00";
const D4 = "2026-12-06T12:00:00+00:00";
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : iso);

function git(cwd: string, args: string[], date = D1): void {
  execFileSync("git", ["-C", cwd, "-c", "init.defaultBranch=main", ...args], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      PATH: process.env.PATH!,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  });
}

function commit(repo: string, date: string): void {
  git(repo, ["add", "-A"], date);
  git(repo, ["commit", "-m", "c"], date);
}

function mv(repo: string, from: string, to: string): void {
  mkdirSync(dirname(join(repo, to)), { recursive: true });
  git(repo, ["mv", from, to]);
}

/** Distinct body per file, so that git pairs renames without doubt. */
const md = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: "${description}"\n---\n# ${name}\n${Array.from({ length: 8 }, (_, i) => `line ${i} of ${name}`).join("\n")}\n`;

function linkDir(target: string, link: string): void {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
}

/** cli-agent-cmd-like repo, `~/.pi/agent/prompts` linked to its cmds/pi. */
function cmdRepo(root: string, home: string): void {
  const repo = join(root, "cmd-repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init"]);
  const add = (path: string, description = `does ${path}`) =>
    writeText(join(repo, path), md(path.split("/").pop()!.replace(".md", ""), description));
  add("cmds/pi/old-name.md");
  add("cmds/elsewhere/moved.md");
  add("cmds/pi/reused.md", "first life");
  commit(repo, D1);
  mv(repo, "cmds/pi/old-name.md", "cmds/pi/new-name.md");
  mv(repo, "cmds/elsewhere/moved.md", "cmds/pi/moved.md");
  mv(repo, "cmds/pi/reused.md", "cmds/pi/successor.md");
  commit(repo, D3);
  writeText(join(repo, "cmds/pi/reused.md"), md("reused", "second life"));
  add("cmds/pi/fresh.md", "Fresh thing: does it");
  add("cmds/pi/legacy-one.md", "LEGACY alias of fresh. Redirect only.");
  add("cmds/pi/_private.md");
  add("cmds/pi/_references/topic/note.md");
  writeText(join(repo, "cmd-family/spb.yml"), "family: spb\ndescription: \"x\"\nentries:\n  - cmd: new-name\n    kind: domain\n  - cmd: fresh\n    kind: domain\n");
  commit(repo, D4);
  add("cmds/pi/untracked.md");
  linkDir(join(repo, "cmds", "pi"), join(home, ".pi", "agent", "prompts"));
}

/** Skill repo: bare remote, optional full clone under ~/Documents/Projects/bhd, shallow clone that `.agents/skills` links into. */
function skillRepo(root: string, home: string, full: "same-origin" | "other-origin" | "none"): void {
  const seed = join(root, "seed");
  mkdirSync(seed, { recursive: true });
  git(seed, ["init"]);
  writeText(join(seed, "skills/active/abw/SKILL.md"), md("abw", "browser work"));
  commit(seed, D1);
  writeText(join(seed, "skills/active/debugging/SKILL.md"), md("debugging", "find bugs"));
  writeText(join(seed, "skills/active/debugging/references/y/SKILL.md"), md("y", "a part of debugging"));
  writeText(join(seed, "skills/active/oldskill/SKILL.md"), md("oldskill", "will be renamed"));
  commit(seed, D2);
  mv(seed, "skills/active/oldskill", "skills/active/renamed");
  commit(seed, D3);
  writeText(join(seed, "skills/active/recent/SKILL.md"), md("recent", "new one"));
  commit(seed, D4);

  const bare = join(root, "remote", "my-skills.git");
  mkdirSync(dirname(bare), { recursive: true });
  git(root, ["clone", "--bare", seed, bare]);
  const fullPath = join(home, "Documents", "Projects", "bhd", "my-skills");
  mkdirSync(dirname(fullPath), { recursive: true });
  if (full === "same-origin") git(root, ["clone", `file://${bare}`, fullPath]);
  if (full === "other-origin") {
    const elsewhere = join(root, "elsewhere", "my-skills.git");
    mkdirSync(dirname(elsewhere), { recursive: true });
    git(root, ["clone", "--bare", seed, elsewhere]);
    git(root, ["clone", `file://${elsewhere}`, fullPath]);
  }
  const shallow = join(home, ".cache", "cmd-pallet", "skills-repo");
  mkdirSync(dirname(shallow), { recursive: true });
  git(root, ["clone", "--depth", "1", `file://${bare}`, shallow]);
  for (const name of ["abw", "debugging", "renamed", "recent"]) {
    linkDir(join(shallow, "skills", "active", name), join(home, ".agents", "skills", name));
  }
}

function piAndHiddenSkills(home: string): void {
  writeText(join(home, ".pi/agent/skills/api-route-probe/SKILL.md"), md("api-route-probe", "pi only"));
  writeText(join(home, ".pi/agent/skills/abw/SKILL.md"), md("abw", "the pi copy"));
  writeText(join(home, ".agents/skills/.system/hidden-one/SKILL.md"), md("hidden-one", "x"));
  writeText(join(home, ".agents/skills/synced/u1/hidden-two/SKILL.md"), md("hidden-two", "x"));
  writeText(join(home, ".agents/skills/.trash/hidden-three/SKILL.md"), md("hidden-three", "x"));
  writeText(join(home, ".agents/skills/not-a-skill/README.md"), "no SKILL.md here\n");
}

const boxes: ReturnType<typeof sandbox>[] = [];

/** Build one home and load its catalog. */
async function catalog(full: "same-origin" | "other-origin" | "none"): Promise<CatalogEntry[]> {
  const box = sandbox();
  boxes.push(box);
  cmdRepo(box.root, box.home);
  skillRepo(box.root, box.home, full);
  piAndHiddenSkills(box.home);
  const { loadCatalog } = await load("uses/catalog");
  return loadCatalog({ home: box.home });
}

afterAll(() => {
  for (const box of boxes.reverse()) box.done();
});

const names = (c: CatalogEntry[], kind: ItemKind) => c.filter((e) => e.kind === kind).map((e) => e.name).sort();
const get = (c: CatalogEntry[], kind: ItemKind, name: string): CatalogEntry => {
  const found = c.filter((e) => e.kind === kind && e.name === name);
  expect(found.length).toBe(1);
  return found[0];
};

describe("catalog with a full clone of the same origin", () => {
  let loaded: Promise<CatalogEntry[]> | undefined;
  /** One build for all tests; a load error fails each test on its own. */
  const full = () => (loaded ??= catalog("same-origin"));

  test("cmds = top-level *.md, not starting with _", async () => {
    const c = await full();
    expect(names(c, "cmd")).toEqual(["fresh", "legacy-one", "moved", "new-name", "reused", "successor", "untracked"]);
  });

  test("skills = top level of .agents/skills and pi-only skills; parts and hidden dirs are not listed", async () => {
    const c = await full();
    expect(names(c, "skill")).toEqual(["abw", "api-route-probe", "debugging", "recent", "renamed"]);
  });

  test("rename -> formerNames and the first add date", async () => {
    const c = await full();
    const item = get(c, "cmd", "new-name");
    expect(item.formerNames).toEqual(["old-name"]);
    expect(day(item.addedAt)).toBe("2026-08-01");
  });

  test("a moved dir keeps the first add date and is no former name", async () => {
    const c = await full();
    const item = get(c, "cmd", "moved");
    expect(item.formerNames).toEqual([]);
    expect(day(item.addedAt)).toBe("2026-08-01");
  });

  test("a former name that is a current item again is not a former name", async () => {
    const c = await full();
    expect(get(c, "cmd", "successor").formerNames).toEqual([]);
    expect(day(get(c, "cmd", "reused").addedAt)).toBe("2026-08-01");
  });

  test("description, legacy, family, path; a file with no add commit has no date", async () => {
    const c = await full();
    expect(get(c, "cmd", "fresh")).toMatchObject({ description: "Fresh thing: does it", legacy: false, family: "spb" });
    expect(day(get(c, "cmd", "fresh").addedAt)).toBe("2026-12-06");
    expect(get(c, "cmd", "legacy-one")).toMatchObject({ legacy: true, family: null });
    expect(get(c, "cmd", "new-name").family).toBe("spb");
    expect(get(c, "cmd", "untracked").addedAt).toBeNull();
    expect(get(c, "cmd", "fresh").path.endsWith("/fresh.md")).toBe(true);
    expect(get(c, "skill", "abw")).toMatchObject({ description: "browser work", legacy: false, family: null });
    expect(get(c, "skill", "abw").path.endsWith("/SKILL.md")).toBe(true);
  });

  test("skill in a shallow clone: the date comes from the full clone", async () => {
    const c = await full();
    expect(day(get(c, "skill", "abw").addedAt)).toBe("2026-08-01");
    expect(day(get(c, "skill", "debugging").addedAt)).toBe("2026-08-02");
    expect(day(get(c, "skill", "recent").addedAt)).toBe("2026-12-06");
  });

  test("skill dir rename -> formerNames and the first add date", async () => {
    const c = await full();
    const item = get(c, "skill", "renamed");
    expect(item.formerNames).toEqual(["oldskill"]);
    expect(day(item.addedAt)).toBe("2026-08-02");
  });

  test("pi-only skill outside git is listed with no date", async () => {
    const c = await full();
    expect(get(c, "skill", "api-route-probe")).toMatchObject({ description: "pi only", addedAt: null, formerNames: [] });
  });

  test("BN-141: skill has positive descBytes (UTF-8) and bodyBytes; cmd has descBytes 0 and positive bodyBytes", async () => {
    const c = await full();
    const skill = get(c, "skill", "abw") as CatalogEntry & { descBytes?: number; bodyBytes?: number };
    const cmd = get(c, "cmd", "fresh") as CatalogEntry & { descBytes?: number; bodyBytes?: number };
    expect(skill.descBytes).toBe(Buffer.byteLength("abw\nbrowser work"));
    expect(skill.descBytes).toBeGreaterThan(0);
    expect(skill.bodyBytes).toBeGreaterThan(0);
    expect(cmd.descBytes).toBe(0);
    expect(cmd.bodyBytes).toBeGreaterThan(0);
  });
});

describe("catalog without the history", () => {
  for (const full of ["none", "other-origin"] as const) {
    test(`shallow clone, full clone = ${full} -> addedAt null (never the shallow date)`, async () => {
      const c = await catalog(full);
      for (const name of ["abw", "debugging", "recent", "renamed"]) expect([name, get(c, "skill", name).addedAt]).toEqual([name, null]);
      expect(day(get(c, "cmd", "fresh").addedAt)).toBe("2026-12-06");
    });
  }
});
