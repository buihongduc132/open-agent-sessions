import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { networkTarget, type MountIo } from "../../shared/mounts";

const ids = new Map<string, string>();

function originKey(raw: string): string | undefined {
  try {
    const url = new URL(raw.includes("://") ? raw : raw.replace(/^(?:[^@/]+@)?([^/:]+):/, "ssh://$1/"));
    if (!url.hostname || !["ssh:", "https:", "http:", "git:"].includes(url.protocol)) return;
    const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (path) return url.hostname.toLowerCase() + (url.port && !(url.protocol === "ssh:" && url.port === "22") ? ":" + url.port : "") + path;
  } catch {
    // A local path or an unsupported transport has no fleet-wide identity.
  }
}

export function gitIdentity(common: string, io?: MountIo): string {
  const cached = ids.get(common);
  if (cached) return cached;
  const config = join(common, "config");
  let origin: string | undefined;
  if (!networkTarget(config, io)) {
    try {
      const p = Bun.spawnSync(["git", "config", "--file", config, "--get", "remote.origin.url"],
        { stdout: "pipe", stderr: "ignore", timeout: 2000 });
      if (p.exitCode === 0) origin = originKey(p.stdout.toString().trim());
    } catch {
      // Fall back to the common Git directory.
    }
  }
  const key = origin ? ["origin", origin] : ["local", hostname(), common];
  const id = createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 32);
  ids.set(common, id);
  return id;
}

export function clearGitIdentities(): void {
  ids.clear();
}
