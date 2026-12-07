/**
 * Plan Tasks 9-11 [U1][U3]. Wire types of the dashboard HTTP API. The page renders only these strings.
 */
import type { HostStateName, QuotaStatus, StatsResult } from "../stats/types";

export interface HostView {
  name: string;
  state: HostStateName;
  /** Display text produced by copy.hostChip, e.g. `main2 · 12 min ago`. */
  chip: string;
}

export interface QuotaView {
  status: QuotaStatus;
  /** Display text produced by copy.quotaText, e.g. `1.2M / 5M tokens this week` or `No cap set`. */
  text: string;
}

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

/** GET /api/stats 200 body. No `title` key anywhere (G8). */
export interface StatsApiResponse {
  result: StatsResult;
  hosts: HostView[];
  quota: QuotaView[];
  generatedAt: string; // ISO
  table: TableView;
  copy: PageCopy;
}

/** GET /api/stats 400 body; `error` is one line naming the bad token. */
export interface ApiErrorResponse {
  error: string;
}

/** GET /healthz body. */
export interface HealthzResponse {
  sha: string;
  refreshedAt: string | null; // ISO of last successful refresh
  ok: boolean;
}

/** Pre-formatted cell for table rendering (output of copy.cellText). */
export interface CellView {
  text: string;
  hint?: string;
}

export const DASH_DEFAULT_PORT = 8797;
export const DASH_DEFAULT_HOST = "127.0.0.1";
export const DASH_DEFAULT_REFRESH_MS = 300_000;
export const DASH_TAILNET_HTTPS_PORT = 18799;
