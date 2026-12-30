import { type MountIo } from "../shared/mounts";
import { resolveProject } from "../stats/project";

export { networkTarget, isNetworkPath, NOT_READ, type MountIo } from "../shared/mounts";

export function useProject(cwd: string | null | undefined, io?: MountIo): string | null {
  return resolveProject(cwd, { io });
}
