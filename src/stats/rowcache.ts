/**
 * Plan Task 4 [U2]. Per-file stats row cache, keyed by computeFingerprint (G6). File mode 0600.
 */
import type { AdapterSessionStats } from "./types";

export interface RowCache {
  get(fp: string): AdapterSessionStats | undefined;
  set(fp: string, row: AdapterSessionStats): void;
  flush(): Promise<void>;
}

export const ROWCACHE_PARSER_VERSION = "stats-1";

export function createRowCache(cacheDir: string): RowCache {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard createRowCache");
}
