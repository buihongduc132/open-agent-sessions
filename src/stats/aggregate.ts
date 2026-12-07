/**
 * Plan Task 3 [U4]. Pure aggregator shared by the CLI and the dashboard server.
 */
import type { Axis, Cell, Metric, SessionStats, StatsErrorCode, StatsGroup, StatsQuery, StatsResult } from "./types";
import {
  DEFAULT_GROUP_BY,
  DEFAULT_METRICS,
  MAX_GROUP_AXES,
  STATS_AXES,
  STATS_ERR,
  STATS_METRICS,
} from "./types";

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

function sumRecord(rec: Record<string, number> | null): number | null {
  if (!rec) return null;
  let total = 0;
  for (const v of Object.values(rec)) total += v;
  return total;
}

/** Metric value of one session (null = not reported). Exported for quota + tests. */
export function sessionMetricValue(row: SessionStats, metric: Metric): number | null {
  switch (metric) {
    case "sessions":
      return 1;
    case "messages":
      return row.messages;
    case "tokens": {
      const t = row.tokens;
      if (!t) return null;
      if (t.total !== null && t.total !== undefined) return t.total;
      if (t.in === null && t.out === null) return null;
      return (t.in ?? 0) + (t.out ?? 0);
    }
    case "duration":
      return row.activeMs;
    case "tools":
      return sumRecord(row.tools);
    case "mcp":
      return sumRecord(row.mcp);
    case "skills":
      return sumRecord(row.skills);
  }
}

/** Axis value of one session (null axis value groups under "n/a"). */
export function sessionAxisValue(row: SessionStats, axis: Axis): string | null {
  switch (axis) {
    case "project":
      return row.project;
    case "agent":
      return row.agent;
    case "model":
      return row.model;
    case "host":
      return row.host;
  }
}

const NA_KEY = "n/a";

interface Acc {
  key: Partial<Record<Axis, string>>;
  rows: SessionStats[];
}

function cellOf(rows: SessionStats[], metric: Metric): Cell {
  let sum = 0;
  let seen = 0;
  for (const row of rows) {
    const v = sessionMetricValue(row, metric);
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    sum += v;
    seen++;
  }
  if (seen === 0) return { value: null, partial: false };
  return { value: sum, partial: seen < rows.length };
}

function cellsOf(rows: SessionStats[]): Record<Metric, Cell> {
  const cells = {} as Record<Metric, Cell>;
  for (const m of STATS_METRICS) cells[m] = cellOf(rows, m);
  return cells;
}

function matchesWhere(row: SessionStats, where: StatsQuery["where"]): boolean {
  for (const axis of STATS_AXES) {
    const allowed = where[axis];
    if (!allowed || allowed.length === 0) continue;
    const v = sessionAxisValue(row, axis) ?? NA_KEY;
    if (!allowed.includes(v)) return false;
  }
  return true;
}

/**
 * Group by 1-2 axes, apply `where` (exact match per axis) and `min` (group value >= N; null never passes),
 * sort by first requested metric desc (nulls last). Cell rules: all null -> {null,false}; some null -> {sum,true}.
 */
export function aggregateStats(rows: SessionStats[], query: StatsQuery): StatsResult {
  const filtered = rows.filter((r) => matchesWhere(r, query.where));
  const map = new Map<string, Acc>();
  for (const row of filtered) {
    const key: Partial<Record<Axis, string>> = {};
    for (const axis of query.groupBy) key[axis] = sessionAxisValue(row, axis) ?? NA_KEY;
    const id = JSON.stringify(query.groupBy.map((a) => key[a]));
    let acc = map.get(id);
    if (!acc) {
      acc = { key, rows: [] };
      map.set(id, acc);
    }
    acc.rows.push(row);
  }

  let groups: StatsGroup[] = [];
  for (const acc of map.values()) groups.push({ key: acc.key, cells: cellsOf(acc.rows) });

  const minEntries = Object.entries(query.min) as [Metric, number][];
  if (minEntries.length > 0) {
    groups = groups.filter((g) =>
      minEntries.every(([metric, n]) => {
        const v = g.cells[metric]?.value;
        return v !== null && v !== undefined && v >= n;
      }),
    );
  }

  const sortMetric = query.metrics[0];
  const labelOf = (g: StatsGroup) => query.groupBy.map((a) => g.key[a] ?? NA_KEY).join("\u0000");
  groups.sort((a, b) => {
    if (sortMetric) {
      const av = a.cells[sortMetric].value;
      const bv = b.cells[sortMetric].value;
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) return bv - av;
    }
    return labelOf(a).localeCompare(labelOf(b));
  });

  const keptKeys = new Set(groups.map((g) => JSON.stringify(query.groupBy.map((a) => g.key[a]))));
  const keptRows =
    minEntries.length > 0
      ? filtered.filter((r) =>
          keptKeys.has(JSON.stringify(query.groupBy.map((a) => sessionAxisValue(r, a) ?? NA_KEY))),
        )
      : filtered;

  return { query, groups, totals: cellsOf(keptRows), sessionCount: keptRows.length };
}

function strOpt(opts: Record<string, string | number | boolean>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = opts[k];
    if (v === undefined || v === null || typeof v === "boolean") continue;
    const s = String(v).trim();
    if (s !== "") return s;
  }
  return undefined;
}

function splitCsv(s: string): string[] {
  return s.split(",").map((x) => x.trim()).filter((x) => x !== "");
}

/**
 * Keys: "group-by" (csv, default agent), "metric" (csv, default sessions,tokens),
 * "where" (`axis=v1,v2;axis2=v3`), "min" (`metric=N;metric2=M`). Throws StatsArgError for >2 axes,
 * unknown axis/metric, non-numeric min, malformed where.
 */
export function parseStatsArgs(opts: Record<string, string | number | boolean>): StatsQuery {
  const groupRaw = strOpt(opts, "group-by", "groupBy");
  let groupBy: Axis[] = [...DEFAULT_GROUP_BY];
  if (groupRaw !== undefined) {
    const parts = splitCsv(groupRaw);
    if (parts.length > MAX_GROUP_AXES) {
      throw new StatsArgError(STATS_ERR.TOO_MANY_AXES, groupRaw, `too many axes (max ${MAX_GROUP_AXES}): "${groupRaw}"`);
    }
    for (const p of parts) {
      if (!(STATS_AXES as readonly string[]).includes(p)) {
        throw new StatsArgError(STATS_ERR.UNKNOWN_AXIS, p, `unknown axis: "${p}"`);
      }
    }
    if (parts.length > 0) groupBy = Array.from(new Set(parts)) as Axis[];
  }

  const metricRaw = strOpt(opts, "metric", "metrics");
  let metrics: Metric[] = [...DEFAULT_METRICS];
  if (metricRaw !== undefined) {
    const parts = splitCsv(metricRaw);
    for (const p of parts) {
      if (!(STATS_METRICS as readonly string[]).includes(p)) {
        throw new StatsArgError(STATS_ERR.UNKNOWN_METRIC, p, `unknown metric: "${p}"`);
      }
    }
    if (parts.length > 0) metrics = Array.from(new Set(parts)) as Metric[];
  }

  const where: StatsQuery["where"] = {};
  const whereRaw = strOpt(opts, "where");
  if (whereRaw !== undefined) {
    for (const clause of whereRaw.split(";").map((c) => c.trim()).filter((c) => c !== "")) {
      const eq = clause.indexOf("=");
      if (eq <= 0) throw new StatsArgError(STATS_ERR.BAD_WHERE, clause, `bad filter: "${clause}"`);
      const axis = clause.slice(0, eq).trim();
      const values = splitCsv(clause.slice(eq + 1));
      if (!(STATS_AXES as readonly string[]).includes(axis)) {
        throw new StatsArgError(STATS_ERR.UNKNOWN_AXIS, axis, `unknown axis: "${axis}"`);
      }
      if (values.length === 0) throw new StatsArgError(STATS_ERR.BAD_WHERE, clause, `bad filter: "${clause}"`);
      const key = axis as Axis;
      where[key] = [...(where[key] ?? []), ...values];
    }
  }

  const min: StatsQuery["min"] = {};
  const minRaw = strOpt(opts, "min");
  if (minRaw !== undefined) {
    for (const clause of minRaw.split(";").map((c) => c.trim()).filter((c) => c !== "")) {
      const eq = clause.indexOf("=");
      if (eq <= 0) throw new StatsArgError(STATS_ERR.BAD_MIN, clause, `bad minimum: "${clause}"`);
      const metric = clause.slice(0, eq).trim();
      const numText = clause.slice(eq + 1).trim();
      if (!(STATS_METRICS as readonly string[]).includes(metric)) {
        throw new StatsArgError(STATS_ERR.UNKNOWN_METRIC, metric, `unknown metric: "${metric}"`);
      }
      const n = Number(numText);
      if (numText === "" || !Number.isFinite(n) || n < 0) {
        throw new StatsArgError(STATS_ERR.BAD_MIN, numText, `minimum is not a number: "${numText}"`);
      }
      min[metric as Metric] = n;
    }
  }

  return { groupBy, metrics, where, min };
}
