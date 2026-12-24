/**
 * Dedup of usage events across hosts, stores and granularity (plan R4).
 */
import type { UsageEvent } from "./types";

export function eventTokens(e: UsageEvent): number {
  return (e.input ?? 0) + (e.output ?? 0) + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0) + (e.reasoning ?? 0) + (e.totalOnly ?? 0);
}

function dedupKey(e: UsageEvent): string {
  return e.granularity === "request" && e.requestId !== null ? `${e.agent}|r|${e.requestId}` : `${e.agent}|s|${e.sessionId}`;
}

/** true when `a` is the better copy: larger total, then earlier ts, then lexical host, alias, sessionId. */
function better(a: UsageEvent, b: UsageEvent): boolean {
  const ta = eventTokens(a);
  const tb = eventTokens(b);
  if (ta !== tb) return ta > tb;
  const ma = a.ts ? Date.parse(a.ts) : Number.POSITIVE_INFINITY;
  const mb = b.ts ? Date.parse(b.ts) : Number.POSITIVE_INFINITY;
  if (ma !== mb) return ma < mb;
  for (const k of ["host", "alias", "sessionId"] as const) if (a[k] !== b[k]) return a[k] < b[k];
  return false;
}

/**
 * Request-level: one copy per `${agent}|${requestId}`. Session-level: one copy per `${agent}|${sessionId}`,
 * and none at all when `requestSessions` (pre-window, all hosts) holds that session.
 * Kept order = first-seen order of the winning copies.
 */
export function dedupeEvents(events: UsageEvent[], requestSessions: Set<string>): { kept: UsageEvent[]; removed: UsageEvent[] } {
  const removed: UsageEvent[] = [];
  const best = new Map<string, { ev: UsageEvent; order: number }>();
  events.forEach((ev, order) => {
    if (ev.granularity === "session" && requestSessions.has(`${ev.agent}|${ev.sessionId}`)) {
      removed.push(ev);
      return;
    }
    const key = dedupKey(ev);
    const cur = best.get(key);
    if (!cur) {
      best.set(key, { ev, order });
    } else if (better(ev, cur.ev)) {
      removed.push(cur.ev);
      best.set(key, { ev, order: cur.order });
    } else {
      removed.push(ev);
    }
  });
  const kept = [...best.values()].sort((a, b) => a.order - b.order).map((x) => x.ev);
  return { kept, removed };
}
