/**
 * Dedup of usage events across hosts, stores and granularity (plan R4).
 */
import type { UsageEvent } from "./types";

export function eventTokens(e: UsageEvent): number {
  return (e.input ?? 0) + (e.output ?? 0) + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0) + (e.reasoning ?? 0) + (e.totalOnly ?? 0);
}

export function unknownTokens(e: UsageEvent): boolean {
  return e.totalOnly == null && e.input == null && e.output == null && e.cacheRead == null && e.cacheWrite == null && e.reasoning == null;
}

function dedupKey(e: UsageEvent): string {
  return e.granularity === "request" && e.requestId !== null ? `${e.agent}|r|${e.requestId}` : `${e.agent}|s|${e.sessionId}`;
}

/** true when `a` is the better copy: larger total, then earlier ts, then lexical host, alias, sessionId. */
function better(a: UsageEvent, b: UsageEvent): boolean {
  const ta = eventTokens(a);
  const tb = eventTokens(b);
  if (unknownTokens(a) !== unknownTokens(b)) return !unknownTokens(a);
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
  const best = new Map<string, UsageEvent>();
  for (const ev of events) {
    if (ev.granularity === "session" && requestSessions.has(`${ev.agent}|${ev.sessionId}`)) {
      removed.push(ev);
      continue;
    }
    const key = dedupKey(ev);
    const cur = best.get(key);
    if (!cur || better(ev, cur)) {
      if (cur) removed.push(cur);
      best.set(key, ev);
    } else removed.push(ev);
  }
  // Map updates preserve insertion order. Allocate store counters only for repeated
  // fingerprints. Keep the largest multiplicity observed in any one store.
  const kept: UsageEvent[] = [];
  const first = new Map<string, UsageEvent>();
  const repeats = new Map<string, { max: number; counts: Map<string, number> }>();
  const store = (e: UsageEvent) => JSON.stringify([e.host, e.alias]);
  for (const ev of best.values()) {
    if (ev.synthetic && ev.copyId) {
      const key = ev.agent + "|" + ev.copyId;
      const prior = first.get(key);
      if (!prior) first.set(key, ev);
      else {
        let group = repeats.get(key);
        if (!group) {
          group = { max: 1, counts: new Map([[store(prior), 1]]) };
          repeats.set(key, group);
        }
        const source = store(ev);
        const count = (group.counts.get(source) ?? 0) + 1;
        group.counts.set(source, count);
        if (count <= group.max) {
          removed.push(ev);
          continue;
        }
        group.max = count;
      }
    }
    kept.push(ev);
  }
  return { kept, removed };
}

// Weak matches are warnings only. Keep the amounts and the original source accounting.
export function ambiguousCopies(events: UsageEvent[]): boolean {
  const seen = new Map<string, UsageEvent>();
  for (const e of events) {
    if (e.granularity === "request" && (e.copyId || !(e.synthetic || e.requestId?.startsWith(e.sessionId + "#")))) continue;
    const key = JSON.stringify([e.agent, e.granularity, e.ts, e.model, eventTokens(e)]);
    const other = seen.get(key);
    if (other && (other.host !== e.host || other.alias !== e.alias)) return true;
    seen.set(key, e);
  }
  return false;
}
