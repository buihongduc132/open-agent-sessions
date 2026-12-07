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

/** GET /api/stats 200 body. No `title` key anywhere (G8). */
export interface StatsApiResponse {
  result: StatsResult;
  hosts: HostView[];
  quota: QuotaView[];
  generatedAt: string; // ISO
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
