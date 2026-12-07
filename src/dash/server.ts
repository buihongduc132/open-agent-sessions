/**
 * Plan Task 9 [U1][U3]. Dashboard HTTP server on Bun.serve.
 */
import { join } from "node:path";
import { aggregateStats, parseStatsArgs, StatsArgError } from "../stats/aggregate";
import { evaluateQuota } from "../stats/quota";
import type { CollectResult, Metric, QuotaCap, StatsResult } from "../stats/types";
import { ROUTE_HEALTHZ, ROUTE_PAGE, ROUTE_STATS, searchToStatsOpts } from "./api";
import {
  AXIS_LABELS,
  EMPTY_TABLE,
  ERROR_BANNER,
  METRIC_LABELS,
  PAGE_TITLE,
  RETRY_LABEL,
  cellText,
  hostChip,
  quotaText,
} from "./copy";
import type { ApiErrorResponse, HealthzResponse } from "./types";
import type { PageApiResponse, PageCopy, TableView } from "./view";
import { DASH_DEFAULT_REFRESH_MS } from "./types";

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
  /** Quota caps from the loaded config; none -> the page shows "No cap set". */
  quota?: QuotaCap[];
}

export interface DashHandle {
  stop(): void;
  port: number;
}

const PAGE_COPY: PageCopy = {
  pageTitle: PAGE_TITLE,
  emptyTable: EMPTY_TABLE,
  errorBanner: ERROR_BANNER,
  retryLabel: RETRY_LABEL,
  quotaUnset: quotaText(null),
  axisLabels: AXIS_LABELS,
  metricLabels: METRIC_LABELS,
};

function buildTable(result: StatsResult): TableView {
  const axes = result.query.groupBy;
  const metrics = result.query.metrics;
  return {
    columns: [
      ...axes.map((a) => ({ id: a, label: AXIS_LABELS[a], kind: "axis" as const })),
      ...metrics.map((m) => ({ id: m, label: METRIC_LABELS[m], kind: "metric" as const })),
    ],
    rows: result.groups.map((g) => ({
      keyText: axes.map((a) => g.key[a] ?? "n/a"),
      cells: metrics.map((m: Metric) => cellText(g.cells[m], m)),
    })),
    totals: metrics.map((m: Metric) => cellText(result.totals[m], m)),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Routes: GET / -> src/dash/page.html; GET /api/stats?groupBy=&metric=&where=&min= -> StatsApiResponse
 * (aggregates the last cached rows; answers < 1 s even when loadRows hangs, G7);
 * GET /healthz -> HealthzResponse. Bad query -> 400 ApiErrorResponse naming the bad token.
 * Quota caps come from the loaded config (evaluateQuota over cached rows).
 */
export function startDash(opts: StartDashOptions): DashHandle {
  const now = opts.now ?? (() => new Date());
  const caps = opts.quota ?? [];
  let cache: CollectResult = { rows: [], hosts: [], coverage: {} };
  let refreshedAt: string | null = null;
  let inFlight = false;

  const refresh = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      cache = await opts.loadRows();
      refreshedAt = now().toISOString();
    } catch (error) {
      process.stderr.write(`oas dash: refresh failed: ${(error as Error).message.split("\n")[0]}\n`);
    } finally {
      inFlight = false;
    }
  };
  void refresh();
  const timer = setInterval(() => void refresh(), opts.refreshMs ?? DASH_DEFAULT_REFRESH_MS);

  const pageFile = Bun.file(join(import.meta.dir, "page.html"));

  const server = Bun.serve({
    port: opts.port,
    hostname: opts.host,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
      if (url.pathname === ROUTE_PAGE) {
        return new Response(pageFile, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === ROUTE_HEALTHZ) {
        const body: HealthzResponse = { sha: opts.sha, refreshedAt, ok: refreshedAt !== null };
        return json(body);
      }
      if (url.pathname === ROUTE_STATS) {
        let query;
        try {
          query = parseStatsArgs(searchToStatsOpts(url.searchParams));
        } catch (error) {
          if (error instanceof StatsArgError) {
            const body: ApiErrorResponse = { error: error.message };
            return json(body, 400);
          }
          throw error;
        }
        const at = now();
        const result = aggregateStats(cache.rows, query);
        const statuses = evaluateQuota(cache.rows, caps, at);
        const body: PageApiResponse = {
          result,
          hosts: cache.hosts.map((h) => ({ name: h.name, state: h.state, chip: hostChip(h, at) })),
          quota: statuses.map((status) => ({ status, text: quotaText(status) })),
          generatedAt: at.toISOString(),
          table: buildTable(result),
          copy: PAGE_COPY,
        };
        return json(body);
      }
      return new Response("not found", { status: 404 });
    },
  });

  return {
    port: server.port ?? opts.port,
    stop() {
      clearInterval(timer);
      server.stop(true);
    },
  };
}
