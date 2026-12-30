import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeDurationMs } from "../src/stats/duration";
import { clearProjectMemo, resolveProject } from "../src/stats/project";
import { clearProjectMemory, loadProjectMemory, saveProjectMemory } from "../src/stats/project/memory";
import { classifyTool } from "../src/stats/tools";

describe("activeDurationMs (T2, G3)", () => {
  test("a 3-day idle gap is capped at 30 min", () => {
    expect(activeDurationMs(["2026-12-01T00:00:00Z", "2026-12-04T00:00:00Z"])).toBe(1_800_000);
  });
  test("gaps under the cap sum exactly, input order does not matter", () => {
    expect(
      activeDurationMs(["2026-12-01T00:20:00Z", "2026-12-01T00:00:00Z", "2026-12-01T00:10:00Z"]),
    ).toBe(1_200_000);
  });
  test("custom capMs applies per gap", () => {
    expect(activeDurationMs(["2026-12-01T00:00:00Z", "2026-12-01T01:00:00Z"], 60_000)).toBe(60_000);
  });
  test("empty list and a single timestamp give null, not 0", () => {
    expect(activeDurationMs([])).toBeNull();
    expect(activeDurationMs(["2026-12-01T00:00:00Z"])).toBeNull();
  });
  test("invalid strings are ignored; fewer than 2 valid gives null, never NaN", () => {
    expect(activeDurationMs(["not-a-date", "2026-12-01T00:00:00Z"])).toBeNull();
    expect(activeDurationMs(["garbage", "2026-12-01T00:00:00Z", "2026-12-01T00:05:00Z"])).toBe(300_000);
  });
});

describe("classifyTool (T2, G4)", () => {
  test("mcp__<server>__<tool> is mcp", () => {
    expect(classifyTool("mcp__slack__post_message")).toEqual({
      kind: "mcp",
      server: "slack",
      tool: "post_message",
    });
  });
  test("server names with single underscores stay whole", () => {
    expect(classifyTool("mcp__my_server__do_it")).toEqual({ kind: "mcp", server: "my_server", tool: "do_it" });
  });
  test("plain names are tools", () => {
    expect(classifyTool("Bash")).toEqual({ kind: "tool", name: "Bash" });
  });
  test("malformed mcp names are never guessed", () => {
    expect(classifyTool("mcp__")).toEqual({ kind: "tool", name: "mcp__" });
    expect(classifyTool("mcp__slack")).toEqual({ kind: "tool", name: "mcp__slack" });
  });
});

function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(
    ["git", "-c", "user.email=t@t.t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

describe("resolveProject (T2, G5)", () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "oas-proj-")));
    clearProjectMemo();
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("symlink path and real path resolve to the same project", () => {
    const real = join(root, "real", "x");
    mkdirSync(real, { recursive: true });
    const link = join(root, "link");
    symlinkSync(real, link);
    const a = resolveProject(real);
    const b = resolveProject(link);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(a).toBe("x");
  });

  test("git worktree path resolves to the main repo name", () => {
    const repo = join(root, "repo1");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    const wt = join(root, "wt", "repo1-feat");
    mkdirSync(join(root, "wt"));
    git(repo, "worktree", "add", "-q", "-b", "feat", wt);
    expect(resolveProject(wt)).toBe("repo1");
    expect(resolveProject(repo)).toBe("repo1");
  });

  test("empty, null and undefined cwd give null", () => {
    expect(resolveProject("")).toBeNull();
    expect(resolveProject(null)).toBeNull();
    expect(resolveProject(undefined)).toBeNull();
  });

  test("nonexistent path falls back to the input basename", () => {
    expect(resolveProject(join(root, "gone", "ghost-proj"))).toBe("ghost-proj");
  });

  test("two calls with the same cwd spawn git once", () => {
    const dir = join(root, "same");
    mkdirSync(dir);
    let spawns = 0;
    const opts = {
      memo: new Map<string, string | null>(),
      gitCommonDir: () => {
        spawns += 1;
        return null;
      },
    };
    expect(resolveProject(dir, opts)).toBe("same");
    expect(resolveProject(dir, opts)).toBe("same");
    expect(spawns).toBe(1);
  });

  test("symlink and real path share one memo entry (one spawn)", () => {
    const real = join(root, "r", "p");
    mkdirSync(real, { recursive: true });
    const link = join(root, "l");
    symlinkSync(real, link);
    let spawns = 0;
    const opts = {
      memo: new Map<string, string | null>(),
      gitCommonDir: () => {
        spawns += 1;
        return null;
      },
    };
    resolveProject(real, opts);
    resolveProject(link, opts);
    expect(spawns).toBe(1);
  });

  test("distinct cwds each spawn once", () => {
    const a = join(root, "a");
    const b = join(root, "b");
    mkdirSync(a);
    mkdirSync(b);
    let spawns = 0;
    const opts = {
      memo: new Map<string, string | null>(),
      gitCommonDir: () => {
        spawns += 1;
        return null;
      },
    };
    resolveProject(a, opts);
    resolveProject(b, opts);
    resolveProject(a, opts);
    expect(spawns).toBe(2);
  });

  test("clearProjectMemo resets the default memo (git spawns again)", () => {
    const dir = join(root, "m");
    mkdirSync(dir);
    expect(resolveProject(dir)).toBe("m");
    expect(() => clearProjectMemo()).not.toThrow();
    expect(resolveProject(dir)).toBe("m");
  });

  test.each([
    ["/x/bhd/beet-orches/components/mod-contractor-payment-wt-w4-456-prod/backend/src", "mod-contractor-payment"],
    ["/x/bhd/vendor-omo-wt-opus56", "vendor-omo"],
    ["/x/bhd/beet-orches/.wt-bo525-f5", "beet-orches"],
    ["/x/repo.wt-feature/sub", "repo"],
    ["/x/repo/.worktrees/feat-a/src", "repo"],
    ["/x/repo/.claude/worktrees/agent-1", "repo"],
    ["/x/home/.local/state/slack-goal/work/632df7b0b711", "slack-goal"],
    ["/x/bhd/plain/gone", "gone"],
  ])("non-git dir %s -> %s", (cwd, want) => {
    expect(resolveProject(cwd, { memo: new Map() })).toBe(want);
  });

  test("an existing git repo named tool-wt-bar keeps its name", () => {
    const repo = join(root, "tool-wt-bar");
    git(root, "init", "-q", repo);
    expect(resolveProject(repo)).toBe("tool-wt-bar");
  });

  test("a removed central worktree keeps its repo name", () => {
    const repo = join(root, "repo1");
    const wt = join(root, "worktrees", "cfg-x");
    const sub = join(wt, "sub");
    const file = join(root, "projects.json");
    git(root, "init", "-q", repo);
    git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    git(repo, "worktree", "add", "-q", "--detach", wt);
    mkdirSync(sub);
    expect(resolveProject(sub)).toBe("repo1");
    saveProjectMemory(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    clearProjectMemo();
    clearProjectMemory();
    git(repo, "worktree", "remove", wt);
    try {
      loadProjectMemory(file);
      for (const dir of [sub, wt, join(wt, "never-seen")]) {
        expect(resolveProject(dir, { memo: new Map() })).toBe("repo1");
      }
    } finally {
      clearProjectMemory();
    }
  });
});
