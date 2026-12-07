/**
 * Plan Task 7 [U2][U3]. Local collector + snapshot cache.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { AdapterRegistry } from "../core/types";
import type { SessionStats, StatsSnapshot } from "./types";

/** Default snapshot dir: ~/.cache/oas/stats */
export const DEFAULT_SNAPSHOT_DIR_SUFFIX = ".cache/oas/stats";

/** `config.host_name ?? os.hostname().split(".")[0]` (T8 may swap in the multi-machine resolver). */
export function resolveHostName(config: { host_name?: string }): string {
  const named = config.host_name?.trim();
  return named ? named : hostname().split(".")[0];
}

/**
 * coverage key `<agent>:<alias>`; adapter without getSessionStats -> 0; adapter error -> one stderr line
 * naming `<agent>:<alias>`, run continues. Stamps `host` on every row.
 */
export function collectLocalStats(
  registry: AdapterRegistry,
  host: string,
): { rows: SessionStats[]; coverage: Record<string, number> } {
  const rows: SessionStats[] = [];
  const coverage: Record<string, number> = {};
  for (const adapter of registry.adapters) {
    const key = `${adapter.agent}:${adapter.alias}`;
    coverage[key] = 0;
    if (!adapter.getSessionStats) continue;
    try {
      const got = adapter.getSessionStats();
      for (const row of got) rows.push({ ...row, host });
      coverage[key] = got.length;
    } catch (error) {
      process.stderr.write(`oas stats: ${key}: ${(error as Error).message.split("\n")[0]}\n`);
    }
  }
  return { rows, coverage };
}

function snapshotDir(dir?: string): string {
  return dir ?? join(process.env.HOME || homedir(), DEFAULT_SNAPSHOT_DIR_SUFFIX);
}

function snapshotPath(host: string, dir?: string): string {
  return join(snapshotDir(dir), `${host.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

/** `<dir>/<host>.json`, mode 0600, JSON holds no `title` key. dir default `~/.cache/oas/stats`. */
export function writeSnapshot(host: string, rows: SessionStats[], dir?: string): void {
  const target = snapshotPath(host, dir);
  const snapshot: StatsSnapshot = { rows, savedAt: new Date().toISOString() };
  try {
    mkdirSync(snapshotDir(dir), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
  } catch (error) {
    process.stderr.write(`oas stats: snapshot not written for ${host}: ${(error as Error).message}\n`);
  }
}

/** null when file missing or invalid JSON. */
export function readSnapshot(host: string, dir?: string): StatsSnapshot | null {
  const target = snapshotPath(host, dir);
  if (!existsSync(target)) return null;
  try {
    const parsed = JSON.parse(readFileSync(target, "utf8"));
    if (!parsed || !Array.isArray(parsed.rows) || typeof parsed.savedAt !== "string") return null;
    return parsed as StatsSnapshot;
  } catch {
    return null;
  }
}
