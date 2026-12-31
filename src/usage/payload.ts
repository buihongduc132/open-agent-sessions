import { isAgentKind } from "../core/constants";
import { NOT_READ } from "../shared/mounts";
import { add, zero } from "./extract-core";
import type { Amount, QuotaSnapshot, SourceTotal, UsageEvent, UsagePayload } from "./types";
import { inWindow } from "./window";

const text = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !v.includes("\0");
const nullable = (v: unknown) => v === null || text(v);
const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
const cost = (v: number) => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const time = (v: unknown) => text(v) && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) === v.slice(0, 10);
const path = (v: unknown) => text(v) && v.startsWith("/") && v !== "/" && !v.split("/").includes("..");

function quotaValid(q: QuotaSnapshot | null, host: string): boolean {
  if (q === null) return true;
  return !!q && q.host === host && text(q.path) && (q.capturedAt === null || time(q.capturedAt)) &&
    !!q.unavailable && typeof q.unavailable === "object" && !Array.isArray(q.unavailable) &&
    Object.entries(q.unavailable).every(([key, value]) => text(key) && count(value)) &&
    Array.isArray(q.windows) && q.windows.every(w => w && w.host === host && text(w.provider) &&
      text(w.source) && nullable(w.group) && nullable(w.account) && text(w.window) &&
      (w.leftPct === null || (cost(w.leftPct) && w.leftPct <= 100)) && typeof w.stale === "boolean" &&
      (w.resetAt === null || time(w.resetAt)) && (w.observedAt === null || time(w.observedAt)));
}

function equal(a: Amount, b: Amount): boolean {
  return a.events === b.events && a.tokens === b.tokens && Math.abs(a.measuredUsd - b.measuredUsd) < 1e-6;
}

function validAmount(a: Amount): boolean {
  return !!a && count(a.tokens) && count(a.events) && cost(a.measuredUsd) &&
    (a.events > 0 || (a.tokens === 0 && a.measuredUsd === 0));
}

function sourceValid(s: SourceTotal, host: string): boolean {
  if (!s || s.host !== host || !text(s.source) || !nullable(s.failed)) return false;
  const split = s.source.indexOf(":");
  if (split < 1 || !isAgentKind(s.source.slice(0, split)) || !text(s.source.slice(split + 1))) return false;
  if (!validAmount(s.raw)) return false;
  const sum = zero();
  for (const bucket of [s.superseded, s.undated, s.outOfWindow, s.shipped]) {
    if (!validAmount(bucket)) return false;
    sum.events += bucket.events;
    sum.tokens += bucket.tokens;
    sum.measuredUsd += bucket.measuredUsd;
  }
  if (!equal(s.raw, sum)) return false;
  if (s.netPath === undefined) return s.failed !== NOT_READ;
  return s.failed === NOT_READ && s.raw.events === 0 && path(s.netPath);
}

function eventValid(e: UsageEvent, p: UsagePayload, sessions: Set<string>): boolean {
  if (!e || e.host !== p.host || !isAgentKind(e.agent) || !text(e.alias) || !text(e.sessionId) ||
    !nullable(e.project) || !nullable(e.provider) || !nullable(e.model)) return false;
  if (e.netCwd !== undefined && !path(e.netCwd)) return false;
  if (e.projectId !== undefined && (!e.project || !text(e.projectId) || !/^[a-f0-9]{32}$/.test(e.projectId))) return false;
  if (e.synthetic !== undefined && typeof e.synthetic !== "boolean") return false;
  if (e.copyId !== undefined && (!e.synthetic || !text(e.copyId) || !/^[a-f0-9]{32}\.\d+$/.test(e.copyId))) return false;
  if (e.startedAt != null && !time(e.startedAt)) return false;
  if (e.ts !== null && !time(e.ts)) return false;
  if (e.granularity === "request") {
    if (!text(e.requestId) || !e.ts || !inWindow(e.ts, p.window) || !sessions.has(e.agent + "|" + e.sessionId)) return false;
  } else if (e.granularity !== "session" || e.requestId !== null || e.synthetic) return false;
  const kinds = [e.input, e.output, e.cacheRead, e.cacheWrite, e.cacheWrite1h, e.reasoning];
  if (e.totalOnly !== null && (!count(e.totalOnly) || kinds.some(v => v !== null))) return false;
  return kinds.every(v => v === null || count(v)) && (e.cacheWrite1h ?? 0) <= (e.cacheWrite ?? 0) &&
    (e.measuredUsd === null || cost(e.measuredUsd));
}

/** Check the original host, window, inventory and per-store arithmetic before any owner reads. */
export function isPayload(value: unknown, window: UsagePayload["window"]): value is UsagePayload {
  const p = value as UsagePayload;
  if (!p || typeof p !== "object" || "error" in p || !text(p.host) || p.window?.since !== window.since || p.window.until !== window.until ||
    !Array.isArray(p.events) || !Array.isArray(p.sources) || !p.sources.length || !Array.isArray(p.requestSessions) ||
    !count(p.ledgerFiles) || !Array.isArray(p.links) || !quotaValid(p.quota, p.host)) return false;
  if (!p.links.every(l => Array.isArray(l) && l.length === 2 && text(l[0]) && text(l[1]) && /^[^:]+:.+$/.test(l[1]))) return false;
  const shipped = new Map<string, Amount>();
  const excluded = new Map<string, number>();
  let rawTokens = 0;
  let rawEvents = 0;
  for (const s of p.sources) {
    if (!sourceValid(s, p.host) || shipped.has(s.source)) return false;
    const agent = s.source.split(":")[0];
    excluded.set(agent, (excluded.get(agent) ?? 0) + s.outOfWindow.events + s.undated.events);
    rawTokens += s.raw.tokens;
    rawEvents += s.raw.events;
    if (!count(rawTokens) || !count(rawEvents)) return false;
    shipped.set(s.source, zero());
  }
  const sessions = new Set<string>();
  for (const key of p.requestSessions) {
    if (!text(key) || !key.includes("|") || !text(key.slice(key.indexOf("|") + 1))) return false;
    if (sessions.has(key)) return false;
    sessions.add(key);
  }
  const unshipped = new Set(sessions);
  for (const e of p.events) {
    if (!eventValid(e, p, sessions)) return false;
    const amount = shipped.get(e.agent + ":" + e.alias);
    if (!amount) return false;
    add(amount, e);
    if (e.granularity === "request") unshipped.delete(e.agent + "|" + e.sessionId);
  }
  // Each extra session needs a distinct excluded request from the same agent.
  for (const key of unshipped) {
    const agent = key.slice(0, key.indexOf("|"));
    const remaining = excluded.get(agent) ?? 0;
    if (!remaining) return false;
    excluded.set(agent, remaining - 1);
  }
  return p.sources.every(s => equal(s.shipped, shipped.get(s.source)!));
}
