/**
 * Plan Task 6 [U2]. Quota caps from config vs measured usage; no provider API.
 */
import type { QuotaCap, QuotaStatus, SessionStats } from "./types";

/**
 * Validates `quota:` from config. Throws `quota[<i>].metric "<x>" is not a known stat` (code QUOTA_UNKNOWN_METRIC),
 * limit must be > 0 (QUOTA_BAD_LIMIT), per in day|week|month (QUOTA_BAD_PERIOD). `undefined` -> [].
 */
export function validateQuotaCaps(raw: unknown): QuotaCap[] {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard validateQuotaCaps");
}

/** No caps -> []. `used` null when every matching session lacks the metric. Window = current day/week/month start of `now`. */
export function evaluateQuota(rows: SessionStats[], caps: QuotaCap[], now: Date): QuotaStatus[] {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard evaluateQuota");
}
