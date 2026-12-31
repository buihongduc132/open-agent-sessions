/**
 * Uses joined with the catalog (pure): name resolution, D4-D6 exclusions, statuses, one row per item x session x day.
 */
import { inWindow } from "../usage/window";
import {
  RARE_MAX_SESSIONS,
  type CatalogEntry,
  type ItemKind,
  type ItemPerf,
  type ItemStatus,
  type ReportHost,
  type ReportItem,
  type SkillsReport,
  type SkillsSummary,
  type UseEvent,
  type UseRow,
  type UsesPayload,
} from "./types";

export interface OfflineHost {
  name: string;
  error: string;
  /** Set = the saved payload of this host is among the payloads. */
  savedAt?: string;
}

export interface ReportInput {
  payloads: UsesPayload[];
  offline: OfflineHost[];
  catalog: CatalogEntry[];
  window: { since: string; until: string };
  generatedAt: string;
  kind?: ItemKind;
}

const DUPLICATE_MS = 60_000;
const NORMALIZED_USD_PER_1M_TOKENS = 3.0;
const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

interface Names {
  exact: Map<string, CatalogEntry>;
  entries: CatalogEntry[];
}

function index(catalog: CatalogEntry[], kind: ItemKind): Names {
  const entries = catalog.filter((e) => e.kind === kind);
  const exact = new Map<string, CatalogEntry>();
  for (const e of entries) exact.set(e.name, e);
  for (const e of entries) for (const old of e.formerNames) if (!exact.has(old)) exact.set(old, e);
  return { exact, entries };
}

/** Near names, like the inject hook: without `-pi`, with `-context`, by slug, then by a unique slug suffix. */
function near(names: Names, name: string): CatalogEntry | undefined {
  const n = name.toLowerCase();
  const direct = names.exact.get(n) ?? names.exact.get(n.replace(/-(pi|opencode)$/, "")) ?? names.exact.get(`${n}-context`);
  if (direct) return direct;
  const want = slug(n);
  if (!want) return undefined;
  const same = names.entries.find((e) => slug(e.name) === want);
  if (same) return same;
  const suffixed = names.entries.filter((e) => slug(e.name).endsWith(`-${want}`));
  return suffixed.length === 1 ? suffixed[0] : undefined;
}

function resolver(catalog: CatalogEntry[]): (e: UseEvent) => CatalogEntry | undefined {
  const byKind = { cmd: index(catalog, "cmd"), skill: index(catalog, "skill") };
  return (e) => {
    if (e.kind !== "any") {
      const hit = byKind[e.kind].exact.get(e.name) ?? (e.loose ? near(byKind[e.kind], e.name) : undefined);
      // a harness reads its generated copy of a skill from a cmd folder
      return hit ?? (e.kind === "cmd" && e.how === "read" ? byKind.skill.exact.get(e.name) : undefined);
    }
    const order: ItemKind[] = e.how === "typed" ? ["cmd", "skill"] : ["skill", "cmd"];
    for (const k of order) {
      const hit = byKind[k].exact.get(e.name);
      if (hit) return hit;
    }
    if (e.loose) for (const k of order) {
      const hit = near(byKind[k], e.name);
      if (hit) return hit;
    }
    return undefined;
  };
}

interface Use {
  event: UseEvent;
  item: CatalogEntry | undefined;
  /** Item identity: resolved `kind name`, else the unlisted name. */
  key: string;
  session: string;
}

function hosts(payloads: UsesPayload[], offline: OfflineHost[]): ReportHost[] {
  const out = new Map<string, ReportHost>();
  for (const p of payloads) out.set(p.host, { name: p.host, state: "live" });
  for (const o of offline) {
    out.set(o.name, o.savedAt
      ? { name: o.name, state: "stale", savedAt: o.savedAt, error: o.error }
      : { name: o.name, state: "offline", error: o.error });
  }
  return [...out.values()];
}

function status(sessions: number, addedAt: string | null, since: string): ItemStatus {
  if (sessions > RARE_MAX_SESSIONS) return "used";
  if (sessions > 0) return "rare";
  if (!addedAt) return "undated";
  return Date.parse(addedAt) >= Date.parse(since) ? "new" : "never";
}

interface Tally {
  sessions: Set<string>;
  uses: number;
  last: string;
  loadCalls: number[];
  loadMs: number[];
  loadTokensTotal: number;
}

function tally(map: Map<string, Tally>, key: string, use: Use): void {
  let t = map.get(key);
  if (!t) map.set(key, (t = { sessions: new Set(), uses: 0, last: "", loadCalls: [], loadMs: [], loadTokensTotal: 0 }));
  t.sessions.add(use.session);
  t.uses++;
  if (use.event.ts > t.last) t.last = use.event.ts;
  if (use.event.how === "called" || use.event.how === "read") {
    const calls = use.event.loadCalls && use.event.loadCalls > 0 ? use.event.loadCalls : 1;
    t.loadCalls.push(calls);
    if (use.event.loadMs !== undefined) t.loadMs.push(use.event.loadMs);
    const tokens = use.event.loadTokens && use.event.loadTokens > 0 ? use.event.loadTokens : Math.ceil((use.item?.bodyBytes ?? 0) / 4);
    t.loadTokensTotal += tokens;
  }
}

function buildItemPerf(t: Tally | undefined, entry: CatalogEntry, totalTurns: number): ItemPerf {
  const calls = t?.loadCalls ?? [];
  const loadCallsAvg = calls.length ? calls.reduce((a, b) => a + b, 0) / calls.length : 0;
  const ms = [...(t?.loadMs ?? [])].sort((a, b) => a - b);
  const loadMsP50 = percentile(ms, 0.5);
  const loadMsP95 = percentile(ms, 0.95);
  const loadMsTotal = ms.reduce((a, b) => a + b, 0);
  const loadTokensTotal = t?.loadTokensTotal ?? 0;
  const loadUsd = (loadTokensTotal / 1_000_000) * NORMALIZED_USD_PER_1M_TOKENS;
  const globalContextTokens = Math.ceil((entry.descBytes ?? 0) / 4) * totalTurns;
  const globalContextUsd = (globalContextTokens / 1_000_000) * NORMALIZED_USD_PER_1M_TOKENS;
  return {
    loadCallsAvg,
    loadMsP50,
    loadMsP95,
    loadMsTotal,
    loadTokensTotal,
    loadUsd,
    globalContextTokens,
    globalContextUsd,
  };
}

export function buildSkillsReport(input: ReportInput): SkillsReport {
  const { payloads, offline, catalog, window, generatedAt, kind } = input;
  const resolve = resolver(catalog);
  const excluded = { edit: 0, scan: 0, maintenance: 0, duplicate: 0 };
  const edited = new Set<string>();
  const candidates: Use[] = [];
  for (const payload of payloads) {
    for (const event of payload.events) {
      if (!inWindow(event.ts, window)) continue;
      const item = resolve(event);
      const use: Use = {
        event,
        item,
        key: item ? `${item.kind}\u0000${item.name}` : `\u0000${event.name}`,
        session: `${event.agent}\u0000${event.sessionId}`,
      };
      if (event.how === "scan") excluded.scan++;
      else if (event.how === "edit") {
        excluded.edit++;
        edited.add(`${use.session}\u0000${use.key}`);
      } else candidates.push(use);
    }
  }
  candidates.sort((a, b) => (a.event.ts < b.event.ts ? -1 : a.event.ts > b.event.ts ? 1 : 0));

  const lastKept = new Map<string, number>();
  const perItem = new Map<string, Tally>();
  const perUnlisted = new Map<string, Tally>();
  const rows = new Map<string, UseRow>();
  const threads = new Map<string, string>();
  for (const p of payloads) for (const [sid, thread] of p.links) if (!threads.has(sid)) threads.set(sid, thread);

  for (const use of candidates) {
    const { event, item } = use;
    const same = `${use.session}\u0000${use.key}\u0000${event.how}`;
    const ms = Date.parse(event.ts);
    const before = lastKept.get(same);
    if (before !== undefined && ms - before <= DUPLICATE_MS) {
      excluded.duplicate++;
      continue;
    }
    lastKept.set(same, ms);
    if (event.how === "read" && edited.has(`${use.session}\u0000${use.key}`)) {
      excluded.maintenance++;
      continue;
    }
    if (!item) {
      if (!kind || event.kind === "any" || event.kind === kind) tally(perUnlisted, event.name, use);
      continue;
    }
    if (kind && item.kind !== kind) continue;
    tally(perItem, use.key, use);
    const day = event.ts.slice(0, 10);
    const rowKey = `${use.key}\u0000${use.session}\u0000${day}`;
    let row = rows.get(rowKey);
    if (!row) {
      rows.set(rowKey, (row = {
        kind: item.kind,
        name: item.name,
        host: event.host,
        agent: event.agent,
        alias: event.alias,
        sessionId: event.sessionId,
        project: event.project,
        thread: threads.get(event.sessionId) ?? null,
        day,
        typed: 0,
        called: 0,
        read: 0,
        last: event.ts,
      }));
    }
    row[event.how as "typed" | "called" | "read"]++;
    if (event.ts > row.last) row.last = event.ts;
  }

  let totalSessions = 0;
  let totalTurns = 0;
  for (const p of payloads) {
    const pEvents = p.events.filter((e) => inWindow(e.ts, window));
    totalSessions += p.sessionCount ?? new Set(pEvents.map((e) => `${e.agent}\u0000${e.sessionId}`)).size;
    totalTurns += p.turnCount ?? pEvents.length;
  }
  const summary: SkillsSummary = {
    totalSessions,
    totalTurns,
    normalizedUsdPer1MTokens: NORMALIZED_USD_PER_1M_TOKENS,
  };

  const items: ReportItem[] = catalog
    .filter((e) => !kind || e.kind === kind)
    .map((e) => {
      const t = perItem.get(`${e.kind}\u0000${e.name}`);
      const sessions = t?.sessions.size ?? 0;
      return {
        ...e,
        sessions,
        uses: t?.uses ?? 0,
        lastUsed: t?.last ?? null,
        status: status(sessions, e.addedAt, window.since),
        perf: buildItemPerf(t, e, totalTurns),
      };
    })
    .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));

  const unlisted = [...perUnlisted]
    .map(([name, t]) => ({ name, sessions: t.sessions.size, uses: t.uses, lastUsed: t.last }))
    .sort((a, b) => b.sessions - a.sessions || b.uses - a.uses || a.name.localeCompare(b.name));

  return {
    window,
    generatedAt,
    hosts: hosts(payloads, offline),
    sources: payloads.flatMap((p) => p.sources),
    items,
    rows: [...rows.values()],
    unlisted,
    excluded,
    summary,
  };
}
