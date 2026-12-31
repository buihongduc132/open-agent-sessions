import { currentMountIo, networkTarget, realIo, stateOf, type MountIo } from "../../shared/mounts";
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

import { gitIdentity, clearGitIdentities } from "./identity";
import { deletedCheckout, nameFromMarker, nameOfNetworkPath } from "./from-path";
import { recallId, recallExact, recallWorktreeRoot, rememberProject } from "./memory";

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

export function resolveProject(cwd: string | null | undefined, opts: ResolveProjectOptions = {}): string | null {
  return projectOf(cwd, opts).project;
}

export function clearProjectMemo(): void {
  const state = stateOf(realIo);
  clearGitIdentities();
  state.projects.clear();
  state.targets.clear();
}

export function projectOf(cwd: string | null | undefined, opts: ResolveProjectOptions = {}): { project: string | null; projectId?: string; netCwd?: string } {
  if (typeof cwd !== "string" || !cwd.trim()) return { project: null };
  const io = opts.io ?? currentMountIo;
  const { projects, targets } = stateOf(io);
  const memo = opts.memo ?? projects;
  if (!targets.has(cwd) || !memo.has(cwd)) targets.set(cwd, networkTarget(cwd, io));
  const netCwd = targets.get(cwd);
  if (!memo.has(cwd)) memo.set(cwd, netCwd ? nameOfNetworkPath(netCwd) : localProject(cwd, opts, memo));
  const project = memo.get(cwd) ?? null;
  if (netCwd) return { project, netCwd };
  const projectId = recallId(cwd, project);
  return projectId ? { project, projectId } : { project };
}

function localProject(cwd: string, opts: ResolveProjectOptions, memo: Map<string, string | null>): string | null {
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    // keep the input path
  }
  if (memo.has(real)) {
    const name = memo.get(real) ?? null;
    const id = recallId(real, name);
    if (id && name) rememberProject(cwd, name, id);
    return name;
  }
  const runner = opts.gitCommonDir ?? spawnGitCommonDir;
  let name: string | null;
  const common = runner(real);
  if (common) {
    let commonReal = common;
    try {
      if (!networkTarget(common, opts.io)) commonReal = realpathSync(common);
    } catch {
      // keep as is
    }
    // <repo>/.git -> <repo>; bare repo dir (<repo>.git or <repo>) -> its own name without .git
    const holder = basename(commonReal) === ".git" ? dirname(commonReal) : commonReal;
    name = basename(holder).replace(/\.git$/, "") || null;
    if (name) {
      const id = gitIdentity(commonReal, opts.io);
      rememberProject(cwd, name, id);
      if (real !== cwd) rememberProject(real, name, id);
    }
  } else {
    const ticket = deletedCheckout(cwd);
    name = recallExact(cwd) ?? recallWorktreeRoot(cwd) ?? ticket ?? nameFromMarker(cwd) ??
      (ticket !== undefined ? ticket : basename(real) || null);
  }
  memo.set(real, name);
  return name;
}
