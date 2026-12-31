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
  if (e.synthetic) return JSON.stringify([e.agent, e.host, e.alias, e.sessionId, e.requestId]);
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
 * Request-level: one copy per provider ID or store-local synthetic request. Session-level: one copy per `${agent}|${sessionId}`,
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
  // Choose one whole store per fingerprint before assigning duplicates to sources.
  const store = (e: UsageEvent) => JSON.stringify([e.host, e.alias]);
  const groups = new Map<string, { winner: string; max: number; counts: Map<string, number> }>();
  for (const ev of best.values()) {
    if (!ev.synthetic || !ev.copyId) continue;
    const key = ev.agent + "|" + ev.copyId;
    const source = store(ev);
    let group = groups.get(key);
    if (!group) {
      group = { winner: source, max: 0, counts: new Map() };
      groups.set(key, group);
    }
    const count = (group.counts.get(source) ?? 0) + 1;
    group.counts.set(source, count);
    if (count > group.max || (count === group.max && source < group.winner)) {
      group.max = count;
      group.winner = source;
    }
  }
  const kept: UsageEvent[] = [];
  for (const ev of best.values()) {
    const group = ev.synthetic && ev.copyId ? groups.get(ev.agent + "|" + ev.copyId) : undefined;
    if (group && group.winner !== store(ev)) removed.push(ev);
    else kept.push(ev);
  }
  return { kept, removed };
}

// A weak candidate in any store makes a cross-store match ambiguous.
export function ambiguousCopies(events: UsageEvent[]): boolean {
  const seen = new Map<string, { first: UsageEvent; multiple: boolean; weak: boolean }>();
  for (const e of events) {
    if (e.granularity === "request" && !(e.synthetic || e.requestId?.startsWith(e.sessionId + "#"))) continue;
    const key = JSON.stringify([e.agent, e.granularity, e.ts, e.model, eventTokens(e)]);
    const group = seen.get(key);
    if (!group) {
      seen.set(key, { first: e, multiple: false, weak: !e.copyId });
      continue;
    }
    group.multiple ||= group.first.host !== e.host || group.first.alias !== e.alias;
    group.weak ||= !e.copyId;
    if (group.multiple && group.weak) return true;
  }
  return false;
}
