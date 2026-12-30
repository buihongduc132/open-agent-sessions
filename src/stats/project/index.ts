import type { MountIo } from "../../shared/mounts";
/**
 * Plan Task 2 [U2]. Project axis: one rule, one function (G5).
 */
import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export interface ResolveProjectOptions {
  io?: MountIo;
  /** Injected `git rev-parse --git-common-dir` runner (returns the common dir or null); default spawns git (2 s timeout). */
  gitCommonDir?: (realCwd: string) => string | null;
  /** Per-run memo keyed by realpath(cwd); default module-level Map. */
  memo?: Map<string, string | null>;
}

const defaultMemo = new Map<string, string | null>();

function spawnGitCommonDir(realCwd: string): string | null {
  try {
    const proc = Bun.spawnSync(["git", "-C", realCwd, "rev-parse", "--git-common-dir"], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000,
    });
    if (proc.exitCode !== 0) return null;
    const out = proc.stdout.toString().trim();
    if (!out) return null;
    return resolve(realCwd, out);
  } catch {
    return null;
  }
}

/**
 * realpath(cwd) (fallback: input), then inside a git worktree -> basename of the dir holding
 * `--git-common-dir`; else basename of the path; `null` for empty. One git spawn per distinct cwd.
 */
export function resolveProject(cwd: string | null | undefined, opts: ResolveProjectOptions = {}): string | null {
  if (typeof cwd !== "string" || cwd.trim() === "") return null;
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    // keep the input path
  }
  const memo = opts.memo ?? defaultMemo;
  if (memo.has(real)) return memo.get(real) ?? null;
  const runner = opts.gitCommonDir ?? spawnGitCommonDir;
  let name: string | null;
  const common = runner(real);
  if (common) {
    let commonReal = common;
    try {
      commonReal = realpathSync(common);
    } catch {
      // keep as is
    }
    // <repo>/.git -> <repo>; bare repo dir (<repo>.git or <repo>) -> its own name without .git
    const holder = basename(commonReal) === ".git" ? dirname(commonReal) : commonReal;
    name = basename(holder).replace(/\.git$/, "") || null;
  } else {
    name = basename(real) || null;
  }
  memo.set(real, name);
  return name;
}

/** Clears the default module-level memo (tests). */
export function clearProjectMemo(): void {
  defaultMemo.clear();
}

export function projectOf(cwd: string | null | undefined, opts?: ResolveProjectOptions): { project: string | null; netCwd?: string } {
  throw new Error("not implemented");
}
