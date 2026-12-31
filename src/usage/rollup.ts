/**
 * Pure fleet rollup (plan R1, R4-R9): dedup -> window (session-level) -> attribute -> price -> group -> reconcile.
 */
import { attributeTicket } from "./attribute";
import { projectLabels } from "./projects";
import { ambiguousCopies, dedupeEvents, eventTokens, unknownTokens } from "./dedupe";
import { priceEvent, type PriceTable } from "./price";
import type {
  Amount,
  BoardSnapshot,
  CostSums,
  MissingRate,
  ReconcileSource,
  SourceTotal,
  TokenSums,
  UsageAxis,
  UsageEvent,
  UsageGroup,
  UsagePayload,
  UsageReport,
} from "./types";
import { UNATTRIBUTED } from "./types";
import { inWindow } from "./window";

export interface BuildUsageInput {
  payloads: UsagePayload[];
  offline: { name: string; error: string }[];
  groupBy: UsageAxis[];
  window: { since: string; until: string };
  board: BoardSnapshot | null;
  boardPath: string;
  prices: PriceTable;
  generatedAt: string;
}

const AGENT_PROVIDER: Record<string, string> = {
  claude: "anthropic",
  codex: "openai",
  gemini: "google",
  antigravity: "google",
  grok: "xai",
};

export function providerOf(ev: UsageEvent): string | null {
  return ev.provider ?? AGENT_PROVIDER[ev.agent] ?? null;
}

const USD_EPS = 1e-6;
const zero = (): Amount => ({ events: 0, tokens: 0, measuredUsd: 0 });
function add(a: Amount, ev: UsageEvent): void {
  a.events += 1;
  a.tokens += eventTokens(ev);
  a.measuredUsd += ev.measuredUsd ?? 0;
}
function addAmount(a: Amount, b: Amount): void {
  a.events += b.events;
  a.tokens += b.tokens;
  a.measuredUsd += b.measuredUsd;
}

function emptyTokens(): TokenSums {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalOnly: 0, total: 0, sessionLevel: 0 };
}
function emptyCost(): CostSums {
  return { measuredUsd: 0, estimatedUsd: 0, unpricedTokens: 0, unpricedEvents: 0 };
}

interface Row {
  ev: UsageEvent;
  axes: Record<UsageAxis, string | null>;
  usd: number | null;
  missingKeys: string[];
}

interface GroupAcc {
  group: UsageGroup;
  sessions: Set<string>;
}

function newGroup(key: Partial<Record<UsageAxis, string>>): GroupAcc {
  return { group: { key, events: 0, sessions: 0, tokens: emptyTokens(), cost: emptyCost() }, sessions: new Set() };
}

function addRow(g: GroupAcc, row: Row): void {
  const { ev } = row;
  const t = g.group.tokens;
  const total = eventTokens(ev);
  t.input += ev.input ?? 0;
  t.output += ev.output ?? 0;
  t.cacheRead += ev.cacheRead ?? 0;
  t.cacheWrite += ev.cacheWrite ?? 0;
  t.reasoning += ev.reasoning ?? 0;
  t.totalOnly += ev.totalOnly ?? 0;
  t.total += total;
  if (ev.granularity === "session") t.sessionLevel += total;
  const c = g.group.cost;
  if (ev.measuredUsd !== null) c.measuredUsd += ev.measuredUsd;
  else if (row.usd !== null) c.estimatedUsd += row.usd;
  else {
    c.unpricedTokens += total;
    c.unpricedEvents += 1;
  }
  g.group.events += 1;
  g.sessions.add(`${ev.agent}|${ev.sessionId}`);
  g.group.sessions = g.sessions.size;
}

const sourceKey = (host: string, source: string) => `${host}/${source}`;


function amountsEqual(a: Amount, b: Amount): boolean {
  return a.events === b.events && a.tokens === b.tokens && Math.abs(a.measuredUsd - b.measuredUsd) < USD_EPS;
}

export function buildUsageReport(input: BuildUsageInput): UsageReport {
  const { payloads, offline, groupBy, window, board, prices } = input;

  // 1. Dedup across every payload, with pre-window request-session keys from every host.
  const requestSessions = new Set<string>();
  const all: UsageEvent[] = [];
  for (const p of payloads) {
    for (const session of p.requestSessions ?? []) requestSessions.add(session);
    for (const ev of p.events) all.push(ev);
  }
  const { kept: deduped, removed } = dedupeEvents(all, requestSessions);

  // 2. Window (session-level only; request-level was windowed at source).
  const rollupOut: UsageEvent[] = [];
  const rollupUndated: UsageEvent[] = [];
  const kept: UsageEvent[] = [];
  let crossingSessions = 0;
  let approximate = false;
  const since = Date.parse(window.since);
  const until = Date.parse(window.until);
  for (const ev of deduped) {
    if (ev.granularity === "session") {
      if (ev.ts === null) {
        rollupUndated.push(ev);
        continue;
      }
      const start = ev.startedAt ? Date.parse(ev.startedAt) : NaN;
      const end = Date.parse(ev.ts);
      if ((start < since && end >= since) || (start <= until && end > until)) crossingSessions++;
      if (!inWindow(ev.ts, window)) {
        rollupOut.push(ev);
        continue;
      }
      approximate = true;
    }
    kept.push(ev);
  }

  // 3. Attribute + price.
  const linksBySession = new Map<string, string[]>();
  for (const p of payloads) {
    for (const [sid, thread] of p.links ?? []) {
      const list = linksBySession.get(sid);
      if (!list) linksBySession.set(sid, [thread]);
      else if (!list.includes(thread)) list.push(thread);
    }
  }
  const label = projectLabels(kept);
  const unknownSources = new Set<string>();
  let unknownTokenEvents = 0;
  // 4. Group.
  const groups = new Map<string, GroupAcc>();
  const totals = newGroup({});
  const unattributed = { project: 0, ticket: 0, topic: 0 };
  const missing = new Map<string, MissingRate>();
  for (const ev of kept) {
    const { ticket, topic } = attributeTicket(ev.sessionId, linksBySession, board);
    const priced = ev.measuredUsd !== null ? { usd: null, missingKeys: [] } : priceEvent(ev, prices);
    const row: Row = {
      ev,
      axes: { host: ev.host, provider: providerOf(ev), model: ev.model, project: label(ev), ticket, topic },
      usd: priced.usd,
      missingKeys: priced.missingKeys,
    };

    if (unknownTokens(ev)) {
      unknownTokenEvents++;
      unknownSources.add(sourceKey(ev.host, `${ev.agent}:${ev.alias}`));
    }
    const key: Partial<Record<UsageAxis, string>> = {};
    for (const axis of groupBy) key[axis] = row.axes[axis] ?? UNATTRIBUTED;
    const id = JSON.stringify(groupBy.map((a) => key[a]));
    let g = groups.get(id);
    if (!g) groups.set(id, (g = newGroup(key)));
    addRow(g, row);
    addRow(totals, row);
    const tokens = eventTokens(row.ev);
    for (const axis of ["project", "ticket", "topic"] as const) if (row.axes[axis] === null) unattributed[axis] += tokens;
    if (row.ev.measuredUsd === null && row.usd === null) {
      const mk = JSON.stringify([row.axes.provider, row.ev.model, row.missingKeys]);
      const m = missing.get(mk) ?? { provider: row.axes.provider, model: row.ev.model, missingKeys: row.missingKeys, tokens: 0, events: 0 };
      m.tokens += tokens;
      m.events += 1;
      missing.set(mk, m);
    }
  }
  const groupList = [...groups.values()]
    .map((g) => g.group)
    .sort((a, b) => b.tokens.total - a.tokens.total || JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));

  // 5. Reconcile per source.
  const sources = new Map<string, ReconcileSource>();
  const sourceOf = (host: string, src: string, base?: SourceTotal): ReconcileSource => {
    const k = sourceKey(host, src);
    let s = sources.get(k);
    if (!s) {
      s = {
        ...(base ?? { host, source: src, raw: zero(), superseded: zero(), outOfWindow: zero(), undated: zero(), shipped: zero(), failed: null }),
        duplicates: zero(),
        rollupOutOfWindow: zero(),
        rollupUndated: zero(),
        kept: zero(),
        ok: false,
      };
      sources.set(k, s);
    }
    return s;
  };
  for (const p of payloads) for (const s of p.sources ?? []) sourceOf(s.host, s.source, s);
  const bucket = (evs: UsageEvent[], field: "duplicates" | "rollupOutOfWindow" | "rollupUndated" | "kept") => {
    for (const ev of evs) add(sourceOf(ev.host, `${ev.agent}:${ev.alias}`)[field], ev);
  };
  bucket(removed, "duplicates");
  bucket(rollupOut, "rollupOutOfWindow");
  bucket(rollupUndated, "rollupUndated");
  bucket(kept, "kept");
  const raw = zero();
  const keptAll = zero();
  for (const s of sources.values()) {
    const sum = zero();
    for (const part of [s.superseded, s.outOfWindow, s.undated, s.duplicates, s.rollupOutOfWindow, s.rollupUndated, s.kept]) addAmount(sum, part);
    s.ok = amountsEqual(sum, s.raw);
    addAmount(raw, s.raw);
    addAmount(keptAll, s.kept);
  }
  const groupTokens = groupList.reduce((n, g) => n + g.tokens.total, 0);
  const sourceList = [...sources.values()];
  const ok = sourceList.every((s) => s.ok) && keptAll.tokens === groupTokens && groupTokens === totals.group.tokens.total;
  const failedSources = [
    ...sourceList.filter((s) => s.failed !== null || unknownSources.has(sourceKey(s.host, s.source))).map((s) => sourceKey(s.host, s.source)),
    ...offline.map((o) => o.name),
  ];

  // 6. Hosts, quota, attribution.
  const hosts: UsageReport["hosts"] = [
    ...payloads.map((p) => ({ name: p.host, state: "live" as const })),
    ...offline.map((o) => ({ name: o.name, state: "offline" as const, error: o.error })),
  ];
  const snapshots = payloads.filter((p) => p.quota).map((p) => p.quota!);
  const unavailableHosts = [...payloads.filter((p) => !p.quota).map((p) => p.host), ...offline.map((o) => o.name)];

  return {
    window,
    generatedAt: input.generatedAt,
    groupBy,
    groups: groupList,
    totals: { ...totals.group, unknownTokenEvents },
    ambiguousCopies: ambiguousCopies(kept),
    timing: {
      attribution: "session end or last update, otherwise start",
      approximate: approximate || crossingSessions > 0,
      crossingSessions,
      approximateTokens: totals.group.tokens.sessionLevel,
      requestTokens: totals.group.tokens.total - totals.group.tokens.sessionLevel,
    },
    unattributed,
    missingRates: [...missing.values()].sort((a, b) => b.tokens - a.tokens),
    attribution: {
      ledgerLinks: payloads.reduce((n, p) => n + (p.links?.length ?? 0), 0),
      ledgerFiles: payloads.reduce((n, p) => n + (p.ledgerFiles ?? 0), 0),
      boardPath: input.boardPath,
      boardCapturedAt: board?.capturedAt ?? null,
      boardAvailable: board !== null,
    },
    reconcile: {
      sources: sourceList,
      raw,
      kept: keptAll,
      groupTokens,
      ok,
      failedSources,
      complete: ok && failedSources.length === 0,
    },
    hosts,
    quota: { snapshots, unavailableHosts },
  };
}

