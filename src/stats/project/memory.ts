import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { networkTarget } from "../../shared/mounts";

export const defaultProjectMemoryPath = (home: string) => join(home, ".cache", "oas", "projects.json");
const names = new Map<string, string>();

function worktreeRoot(dir: string): string | undefined {
  return /^.*?\/worktrees\/[^/]+/.exec(dir)?.[0];
}

export function rememberProject(dir: string, name: string): void {
  names.set(dir, name);
  const root = worktreeRoot(dir);
  if (root) names.set(root, name);
}

export function recallExact(dir: string): string | null {
  return names.get(dir) ?? null;
}

export function recallWorktreeRoot(dir: string): string | null {
  const root = worktreeRoot(dir);
  return root ? recallExact(root) : null;
}

export function loadProjectMemory(file: string): void {
  names.clear();
  try {
    if (networkTarget(file)) return;
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const [dir, name] of Object.entries(data)) {
      if (typeof name === "string" && name) names.set(dir, name);
    }
  } catch {
    // Missing or corrupt cache. Git can rebuild it.
  }
}

export function saveProjectMemory(file: string): void {
  const tmp = file + "." + crypto.randomUUID();
  let created = false;
  try {
    if (networkTarget(file)) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(names)), { mode: 0o600, flag: "wx" });
    created = true;
    renameSync(tmp, file);
  } catch {
    if (created) {
      try { unlinkSync(tmp); } catch { /* best effort */ }
    }
  }
}

export function clearProjectMemory(): void {
  names.clear();
}
