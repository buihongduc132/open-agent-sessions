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
  const params = new URLSearchParams();
  if (query.groupBy.length > 0) params.set("groupBy", query.groupBy.join(","));
  if (query.metrics.length > 0) params.set("metric", query.metrics.join(","));
  const where = Object.entries(query.where)
    .filter(([, values]) => values && values.length > 0)
    .map(([axis, values]) => `${axis}=${(values as string[]).join(",")}`);
  if (where.length > 0) params.set("where", where.join(";"));
  const min = Object.entries(query.min)
    .filter(([, n]) => typeof n === "number")
    .map(([metric, n]) => `${metric}=${n}`);
  if (min.length > 0) params.set("min", min.join(";"));
  return params;
}

/** URLSearchParams -> options accepted by parseStatsArgs (`groupBy` -> `group-by`). Pure key mapping, no validation. */
export function searchToStatsOpts(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  const groupBy = params.get("groupBy") ?? params.get("group-by");
  if (groupBy !== null) out["group-by"] = groupBy;
  for (const key of ["metric", "where", "min"]) {
    const v = params.get(key);
    if (v !== null) out[key] = v;
  }
  return out;
}
