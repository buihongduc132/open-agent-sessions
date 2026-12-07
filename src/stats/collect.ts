/**
 * Plan Task 7 [U2][U3]. Local collector + snapshot cache.
 */
import type { AdapterRegistry } from "../core/types";
import type { SessionStats, StatsSnapshot } from "./types";

/** Default snapshot dir: ~/.cache/oas/stats */
export const DEFAULT_SNAPSHOT_DIR_SUFFIX = ".cache/oas/stats";

/** `config.host_name ?? os.hostname().split(".")[0]` (T8 may swap in the multi-machine resolver). */
export function resolveHostName(config: { host_name?: string }): string {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard resolveHostName");
}

/**
 * coverage key `<agent>:<alias>`; adapter without getSessionStats -> 0; adapter error -> one stderr line
 * naming `<agent>:<alias>`, run continues. Stamps `host` on every row.
 */
export function collectLocalStats(
  registry: AdapterRegistry,
  host: string,
): { rows: SessionStats[]; coverage: Record<string, number> } {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard collectLocalStats");
}

/** `<dir>/<host>.json`, mode 0600, JSON holds no `title` key. dir default `~/.cache/oas/stats`. */
export function writeSnapshot(host: string, rows: SessionStats[], dir?: string): void {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard writeSnapshot");
}

/** null when file missing or invalid JSON. */
export function readSnapshot(host: string, dir?: string): StatsSnapshot | null {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard readSnapshot");
}
