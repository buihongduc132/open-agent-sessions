/**
 * Plan Tasks 9, 11 [U4]. Shared query-string codec so the CLI flags and the page use one grammar.
 */
import type { StatsQuery } from "../stats/types";

/** Route paths. */
export const ROUTE_PAGE = "/";
export const ROUTE_STATS = "/api/stats";
export const ROUTE_HEALTHZ = "/healthz";

/** StatsQuery -> `groupBy=agent,model&metric=sessions,tokens&where=agent=claude&min=tokens=1000` (omit empty parts). */
export function statsQueryToSearch(query: StatsQuery): URLSearchParams {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard statsQueryToSearch");
}

/** URLSearchParams -> options accepted by parseStatsArgs (`groupBy` -> `group-by`). Pure key mapping, no validation. */
export function searchToStatsOpts(params: URLSearchParams): Record<string, string> {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard searchToStatsOpts");
}
