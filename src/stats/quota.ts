/**
 * Plan Task 6 [U2]. Quota caps from config vs measured usage; no provider API.
 */
import { sessionMetricValue } from "./aggregate";
import type { Metric, QuotaCap, QuotaStatus, SessionStats } from "./types";
import { QUOTA_PERIODS, STATS_ERR, STATS_METRICS } from "./types";

function quotaError(code: string, message: string): Error {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

/**
 * Validates `quota:` from config. Throws `quota[<i>].metric "<x>" is not a known stat` (code QUOTA_UNKNOWN_METRIC),
 * limit must be > 0 (QUOTA_BAD_LIMIT), per in day|week|month (QUOTA_BAD_PERIOD). `undefined` -> [].
 */
export function validateQuotaCaps(raw: unknown): QuotaCap[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw quotaError(STATS_ERR.QUOTA_BAD_LIMIT, "quota must be a list");
  return raw.map((item, i): QuotaCap => {
    const rec = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const metric = rec.metric;
    if (typeof metric !== "string" || !(STATS_METRICS as readonly string[]).includes(metric)) {
      throw quotaError(STATS_ERR.QUOTA_UNKNOWN_METRIC, `quota[${i}].metric "${String(metric)}" is not a known stat`);
    }
    const per = rec.per;
    if (typeof per !== "string" || !(QUOTA_PERIODS as readonly string[]).includes(per)) {
      throw quotaError(STATS_ERR.QUOTA_BAD_PERIOD, `quota[${i}].per "${String(per)}" must be day, week or month`);
    }
    const limit = rec.limit;
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
      throw quotaError(STATS_ERR.QUOTA_BAD_LIMIT, `quota[${i}].limit "${String(limit)}" must be a number above 0`);
    }
    const cap: QuotaCap = { metric: metric as Metric, per: per as QuotaCap["per"], limit };
    if (typeof rec.agent === "string" && rec.agent) cap.agent = rec.agent;
    if (typeof rec.model === "string" && rec.model) cap.model = rec.model;
    return cap;
  });
}

function windowStart(per: QuotaCap["per"], now: Date): Date {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  if (per === "month") return new Date(Date.UTC(y, m, 1));
  if (per === "week") {
    const sinceMonday = (now.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(y, m, d - sinceMonday));
  }
  return new Date(Date.UTC(y, m, d));
}

/** No caps -> []. `used` null when every matching session lacks the metric. Window = current day/week/month start of `now`. */
export function evaluateQuota(rows: SessionStats[], caps: QuotaCap[], now: Date): QuotaStatus[] {
  return caps.map((cap): QuotaStatus => {
    const start = windowStart(cap.per, now);
    let used: number | null = null;
    for (const row of rows) {
      if (cap.agent && row.agent !== cap.agent) continue;
      if (cap.model && row.model !== cap.model) continue;
      const ts = Date.parse(row.started ?? row.ended ?? "");
      if (Number.isNaN(ts) || ts < start.getTime()) continue;
      const v = sessionMetricValue(row, cap.metric);
      if (v !== null) used = (used ?? 0) + v;
    }
    return { cap, used, ratio: used === null ? null : used / cap.limit, windowStart: start.toISOString() };
  });
}
