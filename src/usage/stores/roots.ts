import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { currentMountIo, networkTarget, type MountIo } from "../../shared/mounts";

const decode = (s: string) => s.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));

/** An explicit colon-separated list replaces discovery. An empty list disables adoption. */
export function sharedRoots(): string[] {
  const override = process.env.OAS_USAGE_SHARED_ROOTS;
  if (override !== undefined) return override.split(":").filter(isAbsolute);
  try {
    const exports = new Set(readFileSync("/proc/fs/nfsd/exports", "utf8").split("\n")
      .filter(line => line.startsWith("/")).map(line => decode(line.split(/\s/)[0])));
    // Bind aliases must expose the same directory, not merely the same device.
    const mounts = new Map<string, string>();
    for (const line of readFileSync("/proc/self/mountinfo", "utf8").split("\n")) {
      const [, , device, root, point] = line.split(" ");
      if (point && device && root) mounts.set(decode(point), device + " " + root);
    }
    const exported = new Set([...mounts].filter(([point]) => exports.has(point)).map(([, id]) => id));
    return [...mounts].filter(([point, id]) => point !== "/" && exported.has(id)).map(([point]) => point);
  } catch {
    return [];
  }
}

/** Check containment before probing. Stop at links before networkTarget can follow them. */
export function peerPathGuard(roots: string[] | undefined, io: MountIo = currentMountIo) {
  if (!roots) return () => true; // Injected collectors without a policy.
  const allowed = roots.filter(isAbsolute).map(root => resolve(root)).filter(root => root !== "/");
  const checked = new Map<string, boolean>();
  let safe = false;
  const guard: MountIo = {
    mounts: () => io.mounts(),
    lstat(path) {
      try {
        return io.lstat(path);
      } catch (error) {
        // A deleted checkout can still have a project in memory.
        safe = (error as NodeJS.ErrnoException).code === "ENOENT";
        throw error;
      }
    },
    readlink() {
      safe = false;
      throw new Error("peer path contains a symbolic link");
    },
  };
  return (path: string) => {
    if (checked.has(path)) return checked.get(path)!;
    if (!isAbsolute(path) || path.includes("\0") || path.split("/").includes("..") ||
      !allowed.some(root => path === root || path.startsWith(root + "/"))) return false;
    safe = true;
    const local = !networkTarget(path, guard) && safe;
    checked.set(path, local);
    return local;
  };
}
