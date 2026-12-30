import { join } from "node:path";

export const defaultProjectMemoryPath = (home: string) => join(home, ".cache", "oas", "projects.json");

export function rememberProject(dir: string, name: string): void {
  throw new Error("not implemented");
}

export function recallExact(dir: string): string | null {
  throw new Error("not implemented");
}

export function recallWorktreeRoot(dir: string): string | null {
  throw new Error("not implemented");
}

export function loadProjectMemory(file: string): void {
  throw new Error("not implemented");
}

export function saveProjectMemory(file: string): void {
  throw new Error("not implemented");
}

export function clearProjectMemory(): void {
  throw new Error("not implemented");
}
