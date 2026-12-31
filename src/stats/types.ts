/**
 * src/stats/types.ts
 *
 * FINAL contract types for `oas stats` and `oas dash` (plan 2026-12-07-dashboard, Task 1).
 * Metadata only: no session title, no transcript text anywhere in these shapes.
 */
import type { AgentKind } from "../config/types";

export type Axis = "project" | "agent" | "model" | "host";
export type Metric = "sessions" | "messages" | "tokens" | "duration" | "tools" | "mcp" | "skills";

/** Runtime lists in display order (single source for parse, validate and UI). */
export const STATS_AXES: readonly Axis[] = ["project", "agent", "model", "host"];
export const STATS_METRICS: readonly Metric[] = [
  "sessions",
  "messages",
  "tokens",
  "duration",
  "tools",
  "mcp",
  "skills",
];
export const QUOTA_PERIODS = ["day", "week", "month"] as const;

/** Defaults used when a flag or query parameter is absent. */
export const DEFAULT_GROUP_BY: readonly Axis[] = ["agent"];
export const DEFAULT_METRICS: readonly Metric[] = ["sessions", "tokens"];
export const MAX_GROUP_AXES = 2;

export interface TokenCounts {
  total: number | null;
  in: number | null;
  out: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export interface SessionStats {
  id: string;
  host: string;
  agent: AgentKind;
  alias: string;
  project: string | null;
  projectId?: string;
  model: string | null;
  started: string | null; // ISO
  ended: string | null; // ISO
  messages: number | null;
  activeMs: number | null;
  tokens: TokenCounts | null;
  /** plain + mcp tool names -> calls */
  tools: Record<string, number> | null;
  /** server -> calls */
  mcp: Record<string, number> | null;
  /** cmd or skill -> loads (called + read) */
  skills: Record<string, number> | null;
}

/** What an adapter returns; the collector stamps `host`. */
export type AdapterSessionStats = Omit<SessionStats, "host">;

export interface StatsQuery {
  groupBy: Axis[];
  metrics: Metric[];
  where: Partial<Record<Axis, string[]>>;
  min: Partial<Record<Metric, number>>;
}

export interface Cell {
  value: number | null;
  /** true = some sessions in the group did not report this stat (value is a lower bound) */
  partial: boolean;
}

export interface StatsGroup {
  key: Partial<Record<Axis, string>>;
  cells: Record<Metric, Cell>;
}

export interface StatsResult {
  query: StatsQuery;
  groups: StatsGroup[];
  totals: Record<Metric, Cell>;
  sessionCount: number;
}

export interface QuotaCap {
  agent?: string;
  model?: string;
  metric: Metric;
  per: "day" | "week" | "month";
  limit: number;
}

export interface QuotaStatus {
  cap: QuotaCap;
  used: number | null;
  ratio: number | null;
  windowStart: string; // ISO
}

export type HostStateName = "live" | "stale" | "offline";

export interface HostState {
  name: string;
  state: HostStateName;
  savedAt: string | null; // ISO of last good snapshot
  error?: string;
}

/** Output of collectAllStats / loadRows. coverage: host -> "<agent>:<alias>" -> row count. */
export interface CollectResult {
  rows: SessionStats[];
  hosts: HostState[];
  coverage: Record<string, Record<string, number>>;
}

/** Snapshot file shape at ~/.cache/oas/stats/<host>.json (mode 0600). */
export interface StatsSnapshot {
  rows: SessionStats[];
  savedAt: string; // ISO
}

/** Exit codes of `oas stats`. */
export const STATS_EXIT_OK = 0;
export const STATS_EXIT_FAILURE = 1;
export const STATS_EXIT_ARG = 2;

/** Error codes (StatsArgError.code, quota config errors). */
export const STATS_ERR = {
  TOO_MANY_AXES: "STATS_TOO_MANY_AXES",
  UNKNOWN_AXIS: "STATS_UNKNOWN_AXIS",
  UNKNOWN_METRIC: "STATS_UNKNOWN_METRIC",
  BAD_MIN: "STATS_BAD_MIN",
  BAD_WHERE: "STATS_BAD_WHERE",
  QUOTA_UNKNOWN_METRIC: "QUOTA_UNKNOWN_METRIC",
  QUOTA_BAD_LIMIT: "QUOTA_BAD_LIMIT",
  QUOTA_BAD_PERIOD: "QUOTA_BAD_PERIOD",
} as const;
export type StatsErrorCode = (typeof STATS_ERR)[keyof typeof STATS_ERR];

/** Fail-loud marker used by scaffold stubs. */
export const NOT_IMPLEMENTED_PREFIX = "NOT_IMPLEMENTED: oas-dashboard";
