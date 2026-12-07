/**
 * Plan Task 2 [U2]. Project axis: one rule, one function (G5).
 */

export interface ResolveProjectOptions {
  /** Injected `git rev-parse --git-common-dir` runner (returns the common dir or null); default spawns git (2 s timeout). */
  gitCommonDir?: (realCwd: string) => string | null;
  /** Per-run memo keyed by realpath(cwd); default module-level Map. */
  memo?: Map<string, string | null>;
}

/**
 * realpath(cwd) (fallback: input), then inside a git worktree -> basename of the dir holding
 * `--git-common-dir`; else basename of the path; `null` for empty. One git spawn per distinct cwd.
 */
export function resolveProject(cwd: string | null | undefined, opts?: ResolveProjectOptions): string | null {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard resolveProject");
}

/** Clears the default module-level memo (tests). */
export function clearProjectMemo(): void {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard clearProjectMemo");
}
