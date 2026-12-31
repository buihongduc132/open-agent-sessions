import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { networkTarget } from "../../shared/mounts";

export const defaultProjectMemoryPath = (home: string) => join(home, ".cache", "oas", "projects.json");
const names = new Map<string, string>();
const ids = new Map<string, string>();

function worktreeRoot(dir: string): string | undefined {
  return /^.*?\/worktrees\/[^/]+/.exec(dir)?.[0];
}

export function rememberProject(dir: string, name: string, id?: string): void {
  for (const path of [dir, worktreeRoot(dir)]) {
    if (!path) continue;
    names.set(path, name);
    if (id) ids.set(path, id);
    else ids.delete(path);
  }
}

export function recallId(dir: string, name: string | null): string | undefined {
  if (names.get(dir) === name && ids.has(dir)) return ids.get(dir);
  const key = worktreeRoot(dir);
  return key && names.get(key) === name ? ids.get(key) : undefined;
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
  ids.clear();
  try {
    if (networkTarget(file)) return;
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const [dir, name] of Object.entries(data)) {
      if (typeof name === "string" && name) names.set(dir, name);
      else if (Array.isArray(name) && typeof name[0] === "string" && name[0] && typeof name[1] === "string" && /^[a-f0-9]{32}$/.test(name[1])) {
        names.set(dir, name[0]);
        ids.set(dir, name[1]);
      }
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
    writeFileSync(tmp, JSON.stringify(Object.fromEntries([...names].map(([dir, name]) => [dir, ids.has(dir) ? [name, ids.get(dir)] : name]))), { mode: 0o600, flag: "wx" });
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
  ids.clear();
}
