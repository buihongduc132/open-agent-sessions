/** Own tables of the cost pass in the use ledger file (R9, R11): steps, threads, active days, request owners. */
import type { ActiveDay, PerfPayload, ThreadPerf, ThreadMeta } from "./perf-types";

/** One transcript file, or one session of a DB store (path = `<db>#<session id>`). */
export interface PerfUnit { path: string; size: number; mtimeMs: number }

export interface PerfLedger {
  /** Same size + mtime + PERF_RULES_VERSION: nothing to read. */
  known(unit: PerfUnit): boolean;
  /** Takes the ids that have no owner yet for `path`; returns the ids that another path owns. */
  claim(path: string, requestIds: string[]): Set<string>;
  /** Replaces every row of the unit in one transaction. `perf` null = a harness without a reader (active days only). */
  commit(unit: PerfUnit, meta: ThreadMeta, perf: ThreadPerf | null, days: Iterable<string>): void;
  /** R12. `active` holds distinct rows. */
  window(since: string, until: string): Omit<PerfPayload, "unread"> & { active: ActiveDay[] };
  close(): void;
}

export function openPerfLedger(_path: string): PerfLedger {
  throw new Error("not implemented");
}
