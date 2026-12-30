import { networkTarget, realIo, stateOf, type MountIo } from "../shared/mounts";
import { resolveProject } from "../stats/project";

export { networkTarget, isNetworkPath, NOT_READ, type MountIo } from "../shared/mounts";

/** `…/worktrees/<a>[/…]` -> `<a>` (the repo), else the last component. */
function pathName(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  const at = parts.indexOf("worktrees");
  return (at >= 0 ? parts[at + 1] : undefined) ?? parts.at(-1) ?? null;
}

/** `resolveProject` for a local dir; for one on a network disk the name comes from the path only. */
export function useProject(cwd: string | null | undefined, io: MountIo = realIo): string | null {
  if (typeof cwd !== "string" || cwd.trim() === "") return null;
  const { projects } = stateOf(io);
  let name = projects.get(cwd);
  if (name === undefined) {
    const target = networkTarget(cwd, io);
    name = target === null ? resolveProject(cwd) : pathName(target);
    projects.set(cwd, name);
  }
  return name;
}
