import { createHash } from "node:crypto";
import { asRecord, asString, readJsonl, toIso } from "../stats/extract/common";
import { tokenFallback } from "./evidence";
import { n, nonNeg } from "./extract-core";
import type { UsageEvent } from "./types";

const USAGE_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens"] as const;

/** Per-turn deltas of the cumulative `total_token_usage` in a rollout; null when it has no token_count record. */
export function rolloutTurns(path: string) {
  const turns: { ts: string | null; d: Record<string, number>; requestId?: string; fallback?: Partial<UsageEvent> }[] = [];
  const context = createHash("sha256");
  let hasContent = false;
  let prev: Record<string, number> = {};
  for (const rec of readJsonl(path)) {
    const payload = asRecord(rec.payload);
    if (payload?.type !== "token_count") {
      if (payload?.content || payload?.arguments || payload?.output) {
        context.update(JSON.stringify([payload.role, payload.content, payload.arguments, payload.output]));
        hasContent = true;
      }
      continue;
    }
    const total = asRecord(asRecord(payload.info)?.total_token_usage);
    if (!total) continue;
    const requestId = asString(payload.response_id) ?? asString(asRecord(payload.info)?.response_id);
    const fallback = tokenFallback(total.total_tokens, ...USAGE_FIELDS.map(k => total[k]));
    if (fallback) {
      const amount = fallback.totalOnly;
      if (amount != null) {
        fallback.totalOnly = nonNeg(amount - (prev.total_tokens ?? 0));
        prev.total_tokens = amount;
      }
      turns.push({ ts: toIso(rec.timestamp) ?? null, d: {}, fallback, requestId });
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
    cur.total_tokens = n(total.total_tokens);
    if (any || !Object.keys(prev).length) turns.push({ ts: toIso(rec.timestamp) ?? null, d, requestId });
    prev = cur;
  }
  return turns.length ? { turns, context: hasContent ? context.digest("hex") : undefined } : null;
}
