/**
 * Page-facing extension of the locked wire contract (src/dash/types.ts stays as scaffolded).
 * The server returns PageApiResponse; it is assignable to StatsApiResponse.
 */
import type { CellView, StatsApiResponse } from "./types";

/** Pre-formatted table: the page prints these strings and does no number formatting. */
export interface TableView {
  /** Group axis columns first, then one column per metric. */
  columns: { id: string; label: string; kind: "axis" | "metric" }[];
  rows: { keyText: string[]; cells: CellView[] }[];
  totals: CellView[];
}

/** Fixed page strings from copy.ts, so the static page holds no UI text of its own. */
export interface PageCopy {
  pageTitle: string;
  emptyTable: string;
  errorBanner: string;
  retryLabel: string;
  /** Shown in the quota area when `quota` is empty. */
  quotaUnset: string;
  axisLabels: Record<string, string>;
  metricLabels: Record<string, string>;
}

/** GET /api/stats 200 body as served: the locked fields plus `table` and `copy`. */
export interface PageApiResponse extends StatsApiResponse {
  table: TableView;
  copy: PageCopy;
}
