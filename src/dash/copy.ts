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
  skills: "Cmd / skill loads",
};

function ago(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function compact(n: number): string {
  const abs = Math.abs(n);
  const fmt = (v: number, unit: string) => `${v.toFixed(1).replace(/\.0$/, "")}${unit}`;
  if (abs >= 1_000_000_000) return fmt(n / 1_000_000_000, "B");
  if (abs >= 1_000_000) return fmt(n / 1_000_000, "M");
  if (abs >= 10_000) return fmt(n / 1_000, "k");
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.round(ms / 1000)} s`;
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function valueText(value: number, metric: Metric): string {
  return metric === "duration" ? duration(value) : compact(value);
}

/** live -> `main2 · 12 min ago`; stale/offline -> `main2 · offline · cached 3 h ago` (uses savedAt vs now). */
export function hostChip(state: HostState, now: Date): string {
  const saved = state.savedAt ? new Date(state.savedAt) : null;
  const valid = saved !== null && !Number.isNaN(saved.getTime());
  if (state.state === "live") {
    return valid ? `${state.name} \u00b7 ${ago(saved, now)}` : `${state.name} \u00b7 just now`;
  }
  return valid
    ? `${state.name} \u00b7 offline \u00b7 cached ${ago(saved, now)}`
    : `${state.name} \u00b7 offline`;
}

/** null -> {text:"n/a", hint:`This agent does not store <metric label lower-case>`}; partial -> text ends with `~` + PARTIAL_HINT. */
export function cellText(cell: Cell, metric: Metric): CellView {
  if (cell.value === null) {
    return { text: NA_TEXT, hint: `This agent does not store ${METRIC_LABELS[metric].toLowerCase()}` };
  }
  const text = valueText(cell.value, metric);
  return cell.partial ? { text: `${text}${PARTIAL_MARK}`, hint: PARTIAL_HINT } : { text };
}

/** unset cap (no status) -> `No cap set`; else `1.2M / 5M tokens this week`. */
export function quotaText(status: QuotaStatus | null): string {
  if (!status) return QUOTA_UNSET;
  const { cap, used } = status;
  const usedText = used === null ? NA_TEXT : valueText(used, cap.metric);
  const unit = cap.metric === "duration" ? "" : ` ${METRIC_LABELS[cap.metric].toLowerCase()}`;
  return `${usedText} / ${valueText(cap.limit, cap.metric)}${unit} this ${cap.per}`;
}
