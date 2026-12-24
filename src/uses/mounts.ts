/**
 * Which paths are on a network disk, and the project name of a session without reading one (plan A4).
 * A slow NFS server makes one `realpath` or `git` call in a session's working dir take many seconds.
 */
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveProject } from "../stats/project";

export interface MountIo {
  /** Text of /proc/self/mounts; null = not readable. */
  mounts(): string | null;
  lstat(path: string): { isSymbolicLink(): boolean };
  readlink(path: string): string;
}

/** `failed` text of a store that is not read. */
export const NOT_READ = "on a network disk, not read";

/** An idle automount shows only `autofs`, and a file call would mount it. */
const NETWORK = /^(?:nfs.*|cifs|smb3|9p|fuse\.sshfs|autofs)$/;
const MAX_LINKS = 40;

const realIo: MountIo = {
  mounts: () => {
    try {
      return readFileSync("/proc/self/mounts", "utf8");
    } catch {
      return null;
    }
  },
  lstat: (path) => lstatSync(path),
  readlink: (path) => readlinkSync(path),
};

interface State {
  /** mount point -> type */
  points: Map<string, string>;
  /** cwd -> project */
  projects: Map<string, string | null>;
}
/** One per `io`: the mounts text is read once. */
const states = new WeakMap<MountIo, State>();

function stateOf(io: MountIo): State {
  let state = states.get(io);
  if (state) return state;
  const points = new Map<string, string>();
  for (const line of io.mounts()?.split("\n") ?? []) {
    const [, point, type] = line.split(" ");
    // blanks are written as octal escapes; a later line for the same mount point covers the earlier one
    if (point && type) points.set(point.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8))), type);
  }
  states.set(io, (state = { points, projects: new Map() }));
  return state;
}

/** The type of the longest mount point of `path` is a network type. */
function onNetworkMount(path: string, points: Map<string, string>): boolean {
  for (let p = path; ; p = dirname(p)) {
    const type = points.get(p);
    if (type !== undefined) return NETWORK.test(type);
    if (p === dirname(p)) return false;
  }
}

/**
 * `path` with its symlinks followed, when that is on or below a network mount; else null. Symlinks are followed one
 * component at a time and the mount table is asked before each step, so no file call is made on a network disk.
 */
export function networkTarget(path: string, io: MountIo = realIo): string | null {
  const { points } = stateOf(io);
  let at = "/";
  let rest = resolve(path).split("/");
  let links = 0;
  while (rest.length) {
    const part = rest.shift()!;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    if (onNetworkMount(next, points)) return join(next, ...rest);
    try {
      if (!io.lstat(next).isSymbolicLink()) {
        at = next;
        continue;
      }
      if (++links > MAX_LINKS) return null;
      const target = io.readlink(next);
      if (target.startsWith("/")) at = "/";
      rest = [...target.split("/"), ...rest];
    } catch {
      return null; // missing or unreadable: nothing below it can be reached
    }
  }
  return null;
}

export const isNetworkPath = (path: string, io?: MountIo): boolean => networkTarget(path, io) !== null;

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
