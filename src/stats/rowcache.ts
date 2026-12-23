/**
 * Plan Task 4 [U2]. Per-file stats row cache, keyed by computeFingerprint (G6). File mode 0600.
 * Stats rows are metadata only (no title, no text), so that cache holds no transcript content (G8).
 * The pi list digest (issue #71) reuses this store and does keep the session title.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterSessionStats } from "./types";

export interface RowCache<T = AdapterSessionStats> {
  get(fp: string): T | undefined;
  set(fp: string, row: T): void;
  /** Drop every entry whose key is not in `keep` (deleted or rewritten files), so the cache cannot grow without bound. */
  retain?(keep: Set<string>): void;
  flush(): Promise<void>;
}

export const ROWCACHE_PARSER_VERSION = "stats-1";

const CACHE_FILE = "rows.json";

/**
 * Cache backed by `<cacheDir>/rows.json`. `get` serves from memory after one lazy load;
 * `flush` writes synchronously inside the returned promise (so a fire-and-forget call still persists).
 * An unreadable or corrupt file is treated as empty; write failures never throw.
 */
export function createRowCache<T = AdapterSessionStats>(cacheDir: string): RowCache<T> {
  const file = join(cacheDir, CACHE_FILE);
  let rows: Map<string, T> | null = null;
  let dirty = false;

  const load = (): Map<string, T> => {
    if (rows) return rows;
    rows = new Map();
    try {
      if (existsSync(file)) {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, T>;
        for (const [fp, row] of Object.entries(parsed)) rows.set(fp, row);
      }
    } catch {
      rows = new Map();
    }
    return rows;
  };

  return {
    get(fp) {
      return load().get(fp);
    },
    set(fp, row) {
      load().set(fp, row);
      dirty = true;
    },
    retain(keep) {
      const map = load();
      for (const fp of [...map.keys()]) {
        if (!keep.has(fp)) {
          map.delete(fp);
          dirty = true;
        }
      }
    },
    async flush() {
      if (!dirty) return;
      try {
        mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(Object.fromEntries(load())), { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, file);
        dirty = false;
      } catch (error) {
        process.stderr.write(`oas: row cache not written (${(error as Error).message})\n`);
      }
    },
  };
}
