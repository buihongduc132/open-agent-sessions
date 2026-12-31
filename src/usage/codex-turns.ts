import { createHash } from "node:crypto";
import { asRecord, asString, readJsonl, toIso } from "../stats/extract/common";
import { tokenFallback } from "./evidence";
import { n, nonNeg } from "./extract-core";
import type { UsageEvent } from "./types";

const USAGE_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens"] as const;

/** The two totals of a rollout `token_count` record (cumulative and of the last request); null for other records. */
export function tokenCount(rec: Record<string, unknown>): { total?: Record<string, unknown>; last?: Record<string, unknown> } | null {
  const payload = asRecord(rec.payload);
  if (payload?.type !== "token_count") return null;
  const info = asRecord(payload.info);
  return { total: asRecord(info?.total_token_usage), last: asRecord(info?.last_token_usage) };
}

/** Per-turn deltas of the cumulative `total_token_usage` in a rollout; null when it has no token_count record. */
export function rolloutTurns(path: string) {
  const turns: { ts: string | null; d: Record<string, number>; requestId?: string; fallback?: Partial<UsageEvent> }[] = [];
  const context = createHash("sha256");
  let hasContent = false;
  let prev: Record<string, number> = {};
  let previousTotalOnly = false;
  for (const rec of readJsonl(path)) {
    const payload = asRecord(rec.payload);
    const count = tokenCount(rec);
    if (!count) {
      if (payload?.content || payload?.arguments || payload?.output || payload?.input || payload?.name) {
        context.update(JSON.stringify([payload.type, payload.name, payload.role, payload.content, payload.arguments, payload.input, payload.output]));
        hasContent = true;
      }
      continue;
    }
    const total = count.total;
    if (!total) continue;
    const requestId = asString(payload?.response_id) ?? asString(asRecord(payload?.info)?.response_id);
    const ts = toIso(rec.timestamp) ?? null;
    const hasKinds = USAGE_FIELDS.some(k => Number.isFinite(total[k]));
    if (!hasKinds && !Number.isFinite(total.total_tokens)) {
      turns.push({ ts, d: {}, fallback: tokenFallback(null), requestId });
      continue;
    }
    const cur: Record<string, number> = {};
    const d = {} as Record<(typeof USAGE_FIELDS)[number], number>;
    let any = false;
    for (const f of USAGE_FIELDS) {
      cur[f] = n(total[f]);
      d[f] = nonNeg(cur[f] - (prev[f] ?? 0));
      if (d[f]) any = true;
    }
    // Cached input and reasoning are subsets. A total-only checkpoint has no
    // comparable per-kind baseline for the following delta.
    const kinds = Math.max(cur.input_tokens, cur.cached_input_tokens) +
      Math.max(cur.output_tokens, cur.reasoning_output_tokens) + cur.cache_write_input_tokens;
    const totalOnly = n(total.total_tokens) > kinds || !hasKinds;
    cur.total_tokens = Math.max(n(total.total_tokens), kinds);
    const delta = nonNeg(cur.total_tokens - (prev.total_tokens ?? 0));
    const fallback = totalOnly || previousTotalOnly ? tokenFallback(delta) : undefined;
    if ((fallback ? delta : any) || !Object.keys(prev).length) turns.push({ ts, d, requestId, fallback });
    previousTotalOnly = totalOnly;
    prev = cur;
  }
  return turns.length ? { turns, context: hasContent ? context.digest("hex") : undefined } : null;
}
