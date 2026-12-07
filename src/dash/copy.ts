/**
 * Plan Task 10 [U1]. Final UI strings. Every string the page shows comes from here (or the server wire types).
 */
import type { Axis, Cell, HostState, Metric, QuotaStatus } from "../stats/types";
import type { CellView } from "./types";

export const PAGE_TITLE = "OAS usage";
export const EMPTY_TABLE = "No sessions match these filters";
export const NA_TEXT = "n/a";
export const PARTIAL_MARK = "~";
export const PARTIAL_HINT = "Some sessions do not report this";
export const QUOTA_UNSET = "No cap set";
export const ERROR_BANNER = "Could not load stats";
export const RETRY_LABEL = "Try again";

export const AXIS_LABELS: Record<Axis, string> = {
  project: "Project",
  agent: "Agent",
  model: "Model",
  host: "Host",
};

export const METRIC_LABELS: Record<Metric, string> = {
  sessions: "Sessions",
  messages: "Messages",
  tokens: "Tokens",
  duration: "Active time",
  tools: "Tool calls",
  mcp: "MCP calls",
  skills: "Skill calls",
};

/** live -> `main2 · 12 min ago`; stale/offline -> `main2 · offline · cached 3 h ago` (uses savedAt vs now). */
export function hostChip(state: HostState, now: Date): string {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard hostChip");
}

/** null -> {text:"n/a", hint:`This agent does not store <metric label lower-case>`}; partial -> text ends with `~` + PARTIAL_HINT. */
export function cellText(cell: Cell, metric: Metric): CellView {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard cellText");
}

/** unset cap (no status) -> `No cap set`; else `1.2M / 5M tokens this week`. */
export function quotaText(status: QuotaStatus | null): string {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard quotaText");
}
