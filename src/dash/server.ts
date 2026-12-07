/**
 * Plan Task 9 [U1][U3]. Dashboard HTTP server on Bun.serve.
 */
import type { CollectResult } from "../stats/types";

export interface StartDashOptions {
  port: number;
  host: string;
  /** Called by the background refresh only, never per request (G6). */
  loadRows: () => Promise<CollectResult>;
  /** Default DASH_DEFAULT_REFRESH_MS. One in-flight refresh at a time. */
  refreshMs?: number;
  /** Short git sha returned by /healthz. */
  sha: string;
  now?: () => Date;
}

export interface DashHandle {
  stop(): void;
  port: number;
}

/**
 * Routes: GET / -> src/dash/page.html; GET /api/stats?groupBy=&metric=&where=&min= -> StatsApiResponse
 * (aggregates the last cached rows; answers < 1 s even when loadRows hangs, G7);
 * GET /healthz -> HealthzResponse. Bad query -> 400 ApiErrorResponse naming the bad token.
 * Quota caps come from the loaded config (evaluateQuota over cached rows).
 */
export function startDash(opts: StartDashOptions): DashHandle {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard startDash");
}
