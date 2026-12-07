/**
 * Plan Task 3 [U4]. Pure aggregator shared by the CLI and the dashboard server.
 */
import type { Axis, Metric, SessionStats, StatsErrorCode, StatsQuery, StatsResult } from "./types";

/** Thrown by parseStatsArgs; `message` is one line and names the bad token; CLI maps it to exit 2. */
export class StatsArgError extends Error {
  readonly code: StatsErrorCode;
  readonly token: string;
  constructor(code: StatsErrorCode, token: string, message: string) {
    super(message);
    this.name = "StatsArgError";
    this.code = code;
    this.token = token;
  }
}

/**
 * Group by 1-2 axes, apply `where` (exact match per axis) and `min` (group value >= N; null never passes),
 * sort by first requested metric desc (nulls last). Cell rules: all null -> {null,false}; some null -> {sum,true}.
 */
export function aggregateStats(rows: SessionStats[], query: StatsQuery): StatsResult {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard aggregateStats");
}

/**
 * Keys: "group-by" (csv, default agent), "metric" (csv, default sessions,tokens),
 * "where" (`axis=v1,v2;axis2=v3`), "min" (`metric=N;metric2=M`). Throws StatsArgError for >2 axes,
 * unknown axis/metric, non-numeric min, malformed where.
 */
export function parseStatsArgs(opts: Record<string, string | number | boolean>): StatsQuery {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard parseStatsArgs");
}

/** Metric value of one session (null = not reported). Exported for quota + tests. */
export function sessionMetricValue(row: SessionStats, metric: Metric): number | null {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard sessionMetricValue");
}

/** Axis value of one session (null axis value groups under "n/a"). */
export function sessionAxisValue(row: SessionStats, axis: Axis): string | null {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard sessionAxisValue");
}
