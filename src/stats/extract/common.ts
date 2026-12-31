/**
 * Shared helpers for the per-agent stats extractors (plan Tasks 4-5). Metadata only (G8).
 */
import { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { splitJsonlLines } from "../../adapters/fs-utils";
import { computeFingerprint } from "../../shared/fingerprint";
import { detectToolUse } from "../../uses/detect";
import { createRowCache, ROWCACHE_PARSER_VERSION, type RowCache } from "../rowcache";
import type { AdapterSessionStats, TokenCounts } from "../types";

export function warn(message: string): void {
  process.stderr.write(`oas stats: ${message}\n`);
}

/** Parse a JSONL file; bad lines are skipped and reported once on stderr. */
export function readJsonl(filePath: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  let bad = 0;
  for (const line of splitJsonlLines(readFileSync(filePath, "utf8"))) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) records.push(value as Record<string, unknown>);
      else bad += 1;
    } catch {
      bad += 1;
    }
  }
  if (bad > 0) warn(`${bad} unreadable line(s) skipped in ${filePath}`);
  return records;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** ISO string for an ISO string / epoch ms / epoch seconds input, else undefined. */
export function toIso(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
  }
  return undefined;
}

export function minMaxIso(times: string[]): { started: string | null; ended: string | null } {
  if (times.length === 0) return { started: null, ended: null };
  let min = times[0];
  let max = times[0];
  for (const t of times) {
    if (Date.parse(t) < Date.parse(min)) min = t;
    if (Date.parse(t) > Date.parse(max)) max = t;
  }
  return { started: min, ended: max };
}

/** Stats metric `skills`: the cmds and skills one tool call loads (called or read; names from detectToolUse). */
export function bumpLoads(skills: Record<string, number>, tool: string, input: unknown): void {
  for (const ref of detectToolUse(tool, input)) if (ref.how === "called" || ref.how === "read") bump(skills, ref.name);
}

export function bump(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

export function emptyTokens(): TokenCounts {
  return { total: null, in: null, out: null, cacheRead: null, cacheWrite: null };
}

export function addTo(current: number | null, value: number | undefined): number | null {
  if (value === undefined) return current;
  return (current ?? 0) + value;
}

/** Cache key of a file: path + size + mtime + parser version. null when the file cannot be stat'ed. */
export function fileFingerprint(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true });
    return computeFingerprint(path, Number(st.size), st.mtimeNs, ROWCACHE_PARSER_VERSION);
  } catch {
    return null;
  }
}

/** Fingerprint over several files of one session (e.g. grok summary + chat history). */
export function multiFileFingerprint(dir: string, files: string[]): string | null {
  let size = 0;
  let mtime = 0n;
  let any = false;
  for (const f of files) {
    try {
      const st = statSync(f, { bigint: true });
      size += Number(st.size);
      if (st.mtimeNs > mtime) mtime = st.mtimeNs;
      any = true;
    } catch {
      // missing optional file
    }
  }
  return any ? computeFingerprint(dir, size, mtime, ROWCACHE_PARSER_VERSION + "-project-id") : null;
}

/**
 * Run `extract` for every path, serving unchanged files from the row cache (G6).
 * A failing file is skipped with one stderr line; the run never throws.
 */
export function statsWithCache(
  paths: string[],
  extract: (path: string) => AdapterSessionStats,
  cache: RowCache,
  fingerprintOf: (path: string) => string | null = fileFingerprint,
): AdapterSessionStats[] {
  const rows: AdapterSessionStats[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const fp = fingerprintOf(path);
    if (fp) seen.add(fp);
    const hit = fp ? cache.get(fp) : undefined;
    if (hit) {
      rows.push(hit);
      continue;
    }
    try {
      const row = extract(path);
      if (fp) cache.set(fp, row);
      rows.push(row);
    } catch (error) {
      warn(`skipped ${path} (${(error as Error).message})`);
    }
  }
  cache.retain?.(seen);
  void cache.flush();
  return rows;
}

/** Row cache for one adapter instance: `<base>/rows/<agent>-<alias>` (base default `~/.cache/oas/stats`). */
export function adapterRowCache(agent: string, alias: string, baseDir?: string): RowCache {
  const base = baseDir ?? join(homedir(), ".cache", "oas", "stats");
  const safe = `${agent}-${alias}`.replace(/[^A-Za-z0-9._-]/g, "_");
  return createRowCache(join(base, "rows", safe));
}

/**
 * Run `fn` against a read-only handle of `dbPath` and always close it.
 * Missing / locked / unreadable DB -> [] plus one stderr line; never throws.
 */
export function withReadonlyDb<T>(dbPath: string, label: string, fn: (db: Database) => T[]): T[] {
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (error) {
    warn(`${label}: cannot open ${dbPath} (${(error as Error).message})`);
    return [];
  }
  try {
    return fn(db);
  } catch (error) {
    warn(`${label}: query failed on ${dbPath} (${(error as Error).message})`);
    return [];
  } finally {
    db.close();
  }
}

export function tableColumns(db: Database, table: string): Set<string> {
  try {
    return new Set(
      db
        .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
        .all()
        .map((r) => r.name),
    );
  } catch {
    return new Set();
  }
}

/** Group timestamps (any unit toIso accepts) per key. */
export function groupTimes(rows: { key: string; ts: unknown }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { key, ts } of rows) {
    const iso = toIso(ts);
    if (!iso) continue;
    const list = out.get(key);
    if (list) list.push(iso);
    else out.set(key, [iso]);
  }
  return out;
}
