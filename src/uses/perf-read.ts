/** The cost pass over every local store: registry of readers + the common file loop (R9-R12). */
import type { MountIo } from "./mounts";
import type { OpenReader, PerfPayload } from "./perf-types";
import type { FoundStore } from "./readers";

/** A new harness = one reader file + one line here. hermes is read by session, see perf-hermes.ts. */
export const PERF_READERS: Record<string, OpenReader> = {};

/** Reads what changed into the ledger at `ledgerPath` and returns the window. A store with `network` is never opened. */
export function collectPerf(
  _stores: FoundStore[],
  _window: { since: string; until: string },
  _ledgerPath: string,
  _io?: MountIo,
): PerfPayload {
  throw new Error("not implemented");
}
