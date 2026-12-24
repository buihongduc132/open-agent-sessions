/**
 * `--since` / `--until` parsing for `oas usage` (plan R5). ISO timestamps or `<n>m|h|d` before `now`.
 */
import { UsageArgError } from "./types";

export const DEFAULT_SINCE = "7d";
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

function toMs(raw: string, now: Date): number {
  const rel = /^(\d+(?:\.\d+)?)([mhd])$/.exec(raw);
  if (rel) return now.getTime() - Number(rel[1]) * UNIT_MS[rel[2]];
  // ISO date or date-time only (Date.parse accepts too much otherwise).
  if (/^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(raw)) {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return ms;
  }
  throw new UsageArgError(raw, `bad time: "${raw}" (use ISO time or <n>m, <n>h, <n>d)`);
}

/** Default since = now-7d, until = now. since > until -> UsageArgError naming the since value. */
export function parseUsageWindow(opts: { since?: string; until?: string }, now: Date): { since: string; until: string } {
  const sinceRaw = opts.since?.trim() || DEFAULT_SINCE;
  const untilRaw = opts.until?.trim();
  const since = toMs(sinceRaw, now);
  const until = untilRaw ? toMs(untilRaw, now) : now.getTime();
  if (since > until) {
    throw new UsageArgError(sinceRaw, `since "${sinceRaw}" is after until "${untilRaw ?? "now"}"`);
  }
  return { since: new Date(since).toISOString(), until: new Date(until).toISOString() };
}

/** true when `ts` (ISO) lies inside [since, until]. */
export function inWindow(ts: string, window: { since: string; until: string }): boolean {
  const t = Date.parse(ts);
  return t >= Date.parse(window.since) && t <= Date.parse(window.until);
}
