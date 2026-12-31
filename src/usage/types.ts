/**
 * Frozen contract for `oas usage` (plan flow/plans/2026-12-24-fleet-usage-rollup.md).
 * Metadata only: no prompt, message text, title or secret in any of these shapes.
 */

export type UsageAxis = "host" | "provider" | "model" | "project" | "ticket" | "topic";
export const USAGE_AXES: readonly UsageAxis[] = ["host", "provider", "model", "project", "ticket", "topic"];
export const DEFAULT_USAGE_GROUP_BY: readonly UsageAxis[] = ["project"];
export const MAX_USAGE_AXES = 3;
export const UNATTRIBUTED = "unattributed";
export const USAGE_FORMATS = ["json", "text", "events"] as const;
export type UsageFormat = (typeof USAGE_FORMATS)[number];

/** request = one provider call; session = a lifetime/session total (coarse in time, flagged). */
export type Granularity = "request" | "session";

export interface UsageEvent {
  netCwd?: string;
  projectId?: string;
  startedAt?: string | null;
  synthetic?: boolean;
  copyId?: string;
  host: string;
  agent: string;
  alias: string;
  sessionId: string;
  /** Provider request/message id (request) or null (session). */
  requestId: string | null;
  granularity: Granularity;
  /** ISO; null = undated. */
  ts: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  /** Non-cached input. */
  input: number | null;
  /** Visible output; reasoning EXCLUDED. */
  output: number | null;
  cacheRead: number | null;
  /** All cache writes (5m + 1h). */
  cacheWrite: number | null;
  /** Subset of cacheWrite written with 1h TTL (pricing only, not added to totals). */
  cacheWrite1h: number | null;
  reasoning: number | null;
  /** Set only when the source gives a total without kinds (kinds then null). */
  totalOnly: number | null;
  /** Cost reported by the agent itself, only when > 0. */
  measuredUsd: number | null;
}

/** Amounts of one accounting bucket. */
export interface Amount {
  events: number;
  tokens: number;
  measuredUsd: number;
}

/**
 * Per `<host>/<agent>:<alias>` accounting, computed by the extractor on the host that read the store,
 * from the raw store records BEFORE dedup / window. Identity per source:
 * raw = superseded + outOfWindow + undated + shipped   (shipped = events in the payload from this source)
 */
export interface SourceTotal {
  netPath?: string;
  host: string;
  /** `<agent>:<alias>` */
  source: string;
  /** Every usage record read from the store (claude: every assistant usage record, incl. stream repeats). */
  raw: Amount;
  /** Records replaced by a later record of the same id inside one session (claude stream repeats). */
  superseded: Amount;
  /** Request-level events dropped by the source-side window filter. Session-level events are never filtered at source. */
  outOfWindow: Amount;
  /** Request-level events without a timestamp, dropped at source. */
  undated: Amount;
  /** Events shipped in the payload. */
  shipped: Amount;
  /** Non-null = store unreadable / adapter threw; amounts then cover only what was read. */
  failed: string | null;
}

/** `oas usage --local-only --format events` output (remote pull shape). */
export interface UsagePayload {
  host: string;
  window: { since: string; until: string };
  /** Request-level events inside the window + ALL session-level events (unfiltered). */
  events: UsageEvent[];
  /** [sessionId, "channel:thread_ts"] from local app ledgers, oldest first. */
  links: [string, string][];
  ledgerFiles: number;
  quota: QuotaSnapshot | null;
  sources: SourceTotal[];
  /** `${agent}|${sessionId}` of every session that has request-level records at source, BEFORE the window filter. */
  requestSessions: string[];
}

export interface QuotaWindow {
  host: string;
  provider: string;
  source: string;
  group: string | null;
  account: string | null;
  window: string; // "5h" | "7d" | other as captured
  leftPct: number | null;
  resetAt: string | null;
  observedAt: string | null;
  stale: boolean;
}

export interface QuotaSnapshot {
  host: string;
  path: string;
  capturedAt: string | null;
  windows: QuotaWindow[];
  /** provider -> unavailable credential count, as captured */
  unavailable: Record<string, number>;
}

/** Board snapshot written by scripts/usage/pull-board.sh. Ids, ticket numbers and topic tag names only. */
export interface BoardSnapshot {
  capturedAt: string;
  url: string;
  threads: Record<string, { ticket: string | null; topics: string[] }>;
}

export interface TokenSums {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalOnly: number;
  /** input + output + cacheRead + cacheWrite + reasoning + totalOnly */
  total: number;
  /** Part of total that came from session-level events (time placement approximate). */
  sessionLevel: number;
}

export interface CostSums {
  measuredUsd: number;
  estimatedUsd: number;
  unpricedTokens: number;
  unpricedEvents: number;
}

export interface UsageGroup {
  key: Partial<Record<UsageAxis, string>>;
  events: number;
  sessions: number;
  tokens: TokenSums;
  cost: CostSums;
}

export interface MissingRate {
  provider: string | null;
  model: string | null;
  /** e.g. ["model"] (not in table), ["totalOnly"] (no token kinds), ["cache_creation_input_token_cost_above_1hr"] */
  missingKeys: string[];
  tokens: number;
  events: number;
}

export interface ReconcileSource extends SourceTotal {
  /** Shipped events removed by cross-host / cross-granularity dedup. */
  duplicates: Amount;
  /** Session-level events outside the window (filtered in the rollup). */
  rollupOutOfWindow: Amount;
  rollupUndated: Amount;
  kept: Amount;
  /** raw = superseded + outOfWindow + undated + duplicates + rollupOutOfWindow + rollupUndated + kept (events, tokens, measuredUsd) */
  ok: boolean;
}

export interface UsageReport {
  window: { since: string; until: string };
  generatedAt: string;
  groupBy: UsageAxis[];
  groups: UsageGroup[];
  totals: UsageGroup & { unknownTokenEvents: number };
  timing: {
    attribution: "session end or last update, otherwise start";
    approximate: boolean;
    requestTokens: number;
    approximateTokens: number;
    crossingSessions: number;
  };
  ambiguousCopies: boolean;
  /** Tokens whose axis value was null (grouped as "unattributed"). */
  unattributed: Record<"project" | "ticket" | "topic", number>;
  missingRates: MissingRate[];
  attribution: {
    ledgerLinks: number;
    ledgerFiles: number;
    boardPath: string;
    boardCapturedAt: string | null;
    boardAvailable: boolean;
  };
  reconcile: {
    sources: ReconcileSource[];
    /** Sum over sources of each bucket. */
    raw: Amount;
    kept: Amount;
    /** Sum of group token totals. */
    groupTokens: number;
    /** every source ok AND kept.tokens === groupTokens === totals.tokens.total */
    ok: boolean;
    /** host or `<host>/<agent>:<alias>` that failed or was offline */
    failedSources: string[];
    /** ok AND failedSources empty */
    complete: boolean;
  };
  hosts: { name: string; state: "live" | "offline"; error?: string }[];
  quota: { snapshots: QuotaSnapshot[]; unavailableHosts: string[] };
}

export const USAGE_EXIT_OK = 0;
export const USAGE_EXIT_FAILURE = 1;
export const USAGE_EXIT_ARG = 2;

export class UsageArgError extends Error {
  readonly token: string;
  constructor(token: string, message: string) {
    super(message);
    this.name = "UsageArgError";
    this.token = token;
  }
}
