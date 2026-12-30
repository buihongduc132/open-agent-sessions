/** Steps -> loads, prices, lists and shares (R1-R8, R12). Pure: catalog texts and prices come in. */
import type { PerfReport } from "./perf-types";
import type { CatalogEntry, SkillsReport, UseEvent, UseRow, UsesPayload } from "./types";

export const RATE_MODEL = "claude-opus-5-5";

export interface PerfInput {
  payloads: UsesPayload[];
  catalog: CatalogEntry[];
  window: { since: string; until: string };
  /** Rows of the use report; `counted` is set on them (R8, R8b). */
  rows: UseRow[];
  resolve(e: UseEvent): CatalogEntry | undefined;
  /** Text of the catalog file of an item ("" when unreadable), for R3 (1) and (2). */
  text(entry: CatalogEntry): string;
  /** Rates of RATE_MODEL per token. */
  rates: { readUsd: number; writeUsd: number };
}

export function buildPerf(_input: PerfInput): { perf: PerfReport | null; active: SkillsReport["active"] } {
  throw new Error("not implemented");
}
