/**
 * Uses joined with the catalog (pure): name resolution, D4-D6 exclusions, statuses, one row per item x session x day.
 */
import { readFileSync } from "node:fs";
import { loadPrices, priceRow } from "../usage/price";
import { inWindow } from "../usage/window";
import { buildPerf, RATE_MODEL } from "./perf-report";
import {
  RARE_MAX_SESSIONS,
  type CatalogEntry,
  type ItemKind,
  type ItemStatus,
  type ReportHost,
  type ReportItem,
  type SkillsReport,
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
const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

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

/** The catalog item of a use. */
export function resolver(catalog: CatalogEntry[]): (e: UseEvent) => CatalogEntry | undefined {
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
}

function tally(map: Map<string, Tally>, key: string, use: Use): void {
  let t = map.get(key);
  if (!t) map.set(key, (t = { sessions: new Set(), uses: 0, last: "" }));
  t.sessions.add(use.session);
  t.uses++;
  if (use.event.ts > t.last) t.last = use.event.ts;
}

/** Cost of loading and share of all sessions; a failure leaves the use report as it is. */
function cost(
  input: ReportInput,
  rows: UseRow[],
  resolve: (e: UseEvent) => CatalogEntry | undefined,
): Pick<SkillsReport, "perf" | "active"> {
  try {
    const price = priceRow(RATE_MODEL, loadPrices());
    const { perf, active } = buildPerf({
      payloads: input.payloads,
      catalog: input.catalog,
      window: input.window,
      rows,
      resolve,
      text(entry) {
        try {
          return readFileSync(entry.path, "utf8");
        } catch {
          return "";
        }
      },
      rates: { readUsd: price!.cache_read_input_token_cost!, writeUsd: price!.cache_creation_input_token_cost! },
    });
    if (perf && input.kind) perf.loads = perf.loads.filter((l) => l.kind === input.kind);
    return { perf, active };
  } catch (error) {
    process.stderr.write(`oas skills: cost report failed: ${(error as Error).message.split("\n")[0]}\n`);
    return { perf: null, active: [] };
  }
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
        counted: true,
      }));
    }
    row[event.how as "typed" | "called" | "read"]++;
    if (event.ts > row.last) row.last = event.ts;
  }

  const items: ReportItem[] = catalog
    .filter((e) => !kind || e.kind === kind)
    .map((e) => {
      const t = perItem.get(`${e.kind}\u0000${e.name}`);
      const sessions = t?.sessions.size ?? 0;
      return { ...e, sessions, uses: t?.uses ?? 0, lastUsed: t?.last ?? null, status: status(sessions, e.addedAt, window.since) };
    })
    .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));

  const unlisted = [...perUnlisted]
    .map(([name, t]) => ({ name, sessions: t.sessions.size, uses: t.uses, lastUsed: t.last }))
    .sort((a, b) => b.sessions - a.sessions || b.uses - a.uses || a.name.localeCompare(b.name));

  const useRows = [...rows.values()];
  const { perf, active } = cost(input, useRows, resolve);
  return {
    window,
    generatedAt,
    hosts: hosts(payloads, offline),
    sources: payloads.flatMap((p) => p.sources),
    items,
    rows: useRows,
    unlisted,
    excluded,
    perf,
    active,
  };
}
