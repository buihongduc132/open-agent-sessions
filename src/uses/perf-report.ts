/** Steps -> loads, prices, lists and shares (R1-R8, R12). Pure: catalog texts and prices come in. */
import { inWindow } from "../usage/window";
import { PERF_READERS } from "./perf-read";
import {
  SAME_LOAD_MS, SEARCH_BEFORE_MS, type ListSum, type LoadRow, type LoadStep, type PerfReport,
} from "./perf-types";
import type { CatalogEntry, SkillsReport, UseEvent, UseRow, UsesPayload } from "./types";

export const RATE_MODEL = "claude-opus-5-5";

export interface PerfInput {
  payloads: UsesPayload[];
  catalog: CatalogEntry[];
  window: { since: string; until: string };
  /** Rows of the use report; `counted` is set on them (R8, R8b). */
  rows: UseRow[];
  resolve(e: UseEvent): CatalogEntry | undefined;
  /** Text of the catalog file of an item ("" when unreadable), for R3 (1) and (2). */
  text(entry: CatalogEntry): string;
  /** Rates of RATE_MODEL per token. */
  rates: { readUsd: number; writeUsd: number };
}

const MEASURED = (): Set<string> => new Set([...Object.keys(PERF_READERS), "hermes"]);
const GROUPS = ["cmd", "ref", "skill"] as const;
const join = (...parts: string[]): string => parts.join("\u0000");
const split = (source: string): [string, string] => {
  const at = source.indexOf(":");
  return [source.slice(0, at), source.slice(at + 1)];
};

type Step = LoadStep & { host: string };
type Price = LoadRow["usd"];
type Pricer = (s: Step) => Price & { tokens: number };

// ---------------------------------------------------------------- shares (R8, R8b)

function shares(input: PerfInput): { active: SkillsReport["active"]; leftOut: PerfReport["leftOut"] } {
  const { payloads, window, rows } = input;
  const sinceDay = window.since.slice(0, 10);
  const untilDay = window.until.slice(0, 10);
  const measured = new Set(payloads.filter((p) => p.perf).map((p) => p.host));
  /** Stores whose proven evidence starts inside the window; no evidence at all = not before its end. */
  const late = new Map<string, { host: string; agent: string; alias: string; from: string; sessions: Set<string> }>();
  for (const p of payloads) {
    if (!measured.has(p.host)) continue;
    for (const s of p.sources) {
      const [agent, alias] = split(s.source);
      const from = s.oldest?.slice(0, 10) ?? untilDay;
      if (from > sinceDay) late.set(join(p.host, agent, alias), { host: p.host, agent, alias, from, sessions: new Set() });
    }
  }
  const counted = (host: string, agent: string, alias: string, day: string): boolean =>
    measured.has(host) && day >= (late.get(join(host, agent, alias))?.from ?? "");
  for (const row of rows) row.counted = counted(row.host, row.agent, row.alias, row.day);

  /** host, agent -> day ("" = the whole window) -> sessions */
  const sessions = new Map<string, { host: string; agent: string; days: Map<string, Set<string>> }>();
  const add = (host: string, agent: string, alias: string, sessionId: string, day: string) => {
    if (day < sinceDay || day > untilDay) return;
    if (!counted(host, agent, alias, day)) return void late.get(join(host, agent, alias))?.sessions.add(sessionId);
    const key = join(host, agent);
    let at = sessions.get(key);
    if (!at) sessions.set(key, (at = { host, agent, days: new Map([["", new Set()]]) }));
    let of = at.days.get(day);
    if (!of) at.days.set(day, (of = new Set()));
    of.add(sessionId);
    at.days.get("")!.add(sessionId);
  };
  for (const p of payloads) {
    if (!p.perf) continue;
    for (const [agent, alias, sessionId, day] of p.perf.active) add(p.host, agent, alias, sessionId, day);
    // a session with a use is a session, also when the cost pass did not see it
    for (const e of p.events) if (inWindow(e.ts, window)) add(p.host, e.agent, e.alias, e.sessionId, e.ts.slice(0, 10));
  }
  return {
    active: [...sessions.values()].flatMap(({ host, agent, days }) =>
      [...days].map(([day, of]) => ({ host, agent, day: day || null, sessions: of.size })),
    ),
    leftOut: [...late.values()].map((l) => ({ ...l, sessions: l.sessions.size })),
  };
}

// ---------------------------------------------------------------- loads (R3-R6)

interface Load { entry: CatalogEntry; steps: Step[]; last: number }
interface Loose { refs: number; searches: number; tokens: number; usd: number }
interface Wait { ms: number | null; share: number }

/** At the same time: typed text, then searches, items, files behind them. */
const rank = (s: Step): number => (s.route === "inline" ? 0 : s.target === "search" ? 1 : s.target === "item" ? 2 : 3);

/** The command load that a `_references` / `_script` file belongs to (R3). */
function cmdOwner(file: string, loads: Load[], text: (e: CatalogEntry) => string): Load | undefined {
  const latest = [...loads].reverse();
  const parts = file.split("/");
  const nested = parts.length > 2;
  const folder = `${parts.slice(0, -1).join("/")}/`;
  const family = parts[1];
  return (
    latest.find((l) => text(l.entry).includes(file)) ??
    (nested ? latest.find((l) => text(l.entry).includes(folder)) : undefined) ??
    (nested
      ? latest.find((l) => l.entry.family === family || l.entry.name === family || l.entry.name.startsWith(`${family}-`))
      : undefined)
  );
}

/** The steps of one thread, by time -> its loads; steps that belong to no item go to `loose`. */
function threadLoads(input: PerfInput, steps: Step[], loose: (s: Step) => void): Load[] {
  const loads: Load[] = [];
  /** Item -> its latest load of any route (what a skill file belongs to). */
  const latest = new Map<string, Load>();
  /** Item -> its latest load that needed a tool call: only such a load takes further steps (R5). */
  const open = new Map<string, Load>();
  let searches: Step[] = [];
  const resolve = (s: Step, kind: LoadStep["kind"], name: string) =>
    input.resolve({
      host: s.host, agent: s.agent, alias: s.alias, sessionId: s.sessionId, ts: s.ts, project: null, kind, name,
      how: s.route === "tool" ? "called" : s.route === "file" ? "read" : "typed", loose: false,
    });
  const add = (load: Load, s: Step) => {
    load.steps.push(s);
    load.last = Math.max(load.last, Date.parse(s.ts));
  };

  const keyOf = (entry: CatalogEntry) => join(entry.kind, entry.name);
  /** A new load; one of a tool call also takes the searches before it. */
  const start = (entry: CatalogEntry, s: Step) => {
    const load: Load = { entry, steps: [s], last: Date.parse(s.ts) };
    loads.push(load);
    latest.set(keyOf(entry), load);
    if (s.route === "inline") return;
    open.set(keyOf(entry), load);
    for (const search of searches) {
      if (load.last - Date.parse(search.ts) <= SEARCH_BEFORE_MS) load.steps.push(search);
      else loose(search);
    }
    searches = [];
  };

  for (const s of [...steps].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : rank(a) - rank(b)))) {
    if (s.target === "search") {
      searches.push(s);
      continue;
    }
    if (s.target === "ref") {
      let owner: Load | undefined;
      if (s.kind === "skill") {
        const skill = resolve(s, "skill", s.name.slice(0, s.name.indexOf("/")));
        owner = skill && latest.get(keyOf(skill));
      } else owner = cmdOwner(s.name, loads, input.text);
      if (!owner) {
        loose(s);
        continue;
      }
      // never the inline load: its item's latest load of a tool call, else the file read opens one
      const called = open.get(keyOf(owner.entry));
      if (called) add(called, s);
      else start(owner.entry, s);
      continue;
    }
    const entry = resolve(s, s.kind, s.name);
    if (!entry) {
      loose(s);
      continue;
    }
    const before = open.get(keyOf(entry));
    if (s.route !== "inline" && before && Date.parse(s.ts) - before.last <= SAME_LOAD_MS) add(before, s);
    else start(entry, s);
  }
  searches.forEach(loose);
  return loads;
}

/** Request -> the longest wait of its load calls (null = one is not measured) and the sum of their shares. */
function requestWaits(steps: Step[]): Map<string, Wait> {
  const out = new Map<string, Wait>();
  for (const s of steps) {
    if (s.request === null) continue;
    const at = out.get(s.request);
    if (!at) out.set(s.request, { ms: s.waitMs, share: s.share });
    else {
      at.ms = at.ms === null || s.waitMs === null ? null : Math.max(at.ms, s.waitMs);
      at.share += s.share;
    }
  }
  return out;
}

function row(load: Load, waits: Map<string, Wait>, price: Pricer): LoadRow {
  const [first] = load.steps;
  const own = new Map<string, number>();
  const usd = { text: 0, requests: 0, kept: 0 };
  let tokens = 0;
  let calls = 0;
  let requests = 0;
  for (const s of load.steps) {
    const p = price(s);
    tokens += p.tokens;
    usd.text += p.text;
    usd.requests += p.requests;
    usd.kept += p.kept;
    calls += s.calls;
    requests += s.share;
    if (s.request !== null) own.set(s.request, (own.get(s.request) ?? 0) + s.share);
  }
  // R4, R5: each request of the load once; not measured for text that was already there
  let waitMs: number | null = first.route === "inline" || !own.size ? null : 0;
  let waitShareMs = waitMs;
  for (const [request, share] of own) {
    const wait = waits.get(request)!;
    if (waitMs === null || wait.ms === null) {
      waitMs = waitShareMs = null;
      break;
    }
    waitMs += wait.ms;
    waitShareMs! += wait.share ? (wait.ms * share) / wait.share : 0;
  }
  return {
    kind: load.entry.kind, name: load.entry.name, host: first.host, agent: first.agent, alias: first.alias,
    sessionId: first.sessionId, day: first.ts.slice(0, 10), route: first.route, calls, requests,
    searches: load.steps.filter((s) => s.target === "search").length,
    refs: load.steps.filter((s) => s.target === "ref").length,
    waitMs, waitShareMs, tokens, usd,
  };
}

// ---------------------------------------------------------------- lists (R2)

function lists(input: PerfInput): PerfReport["lists"] {
  const since = input.window.since.slice(0, 10);
  const until = input.window.until.slice(0, 10);
  type Sum = { host: string; agent: string; threads: number; listed: number; requests: number; groups: ListSum[] };
  const sums = new Map<string, Sum>();
  for (const p of input.payloads) {
    for (const t of p.perf?.threads ?? []) {
      if (t.day < since || t.day > until) continue;
      const key = join(p.host, t.agent);
      let sum = sums.get(key);
      if (!sum) {
        const groups = GROUPS.map(() => ({ lines: 0, chars: 0, carried: 0 }));
        sums.set(key, (sum = { host: p.host, agent: t.agent, threads: 0, listed: 0, requests: 0, groups }));
      }
      sum.threads += t.threads;
      sum.listed += t.listed;
      sum.requests += t.requests;
      GROUPS.forEach((g, i) => {
        sum.groups[i].lines += t[g].lines;
        sum.groups[i].chars += t[g].chars;
        sum.groups[i].carried += t[g].carried;
      });
    }
  }
  const { readUsd, writeUsd } = input.rates;
  return [...sums.values()].flatMap(({ host, agent, threads, listed, requests, groups }) =>
    GROUPS.map((group, i) => ({
      host, agent, group, threads, listed, requests,
      linesPerThread: groups[i].lines / threads,
      tokensPerThread: groups[i].chars / 4 / threads,
      usd: { text: (groups[i].chars / 4) * writeUsd, kept: (groups[i].carried / 4) * readUsd },
    })),
  );
}

// ----------------------------------------------------------------

/** "<agent> on <host>", with the number of stores when other stores of that harness were read. */
function unreadStores(p: UsesPayload): string[] {
  const counts = new Map<string, number>();
  for (const source of p.perf?.unread ?? []) counts.set(split(source)[0], (counts.get(split(source)[0]) ?? 0) + 1);
  return [...counts].map(([agent, n]) => {
    const all = p.sources.filter((s) => split(s.source)[0] === agent).length;
    return `${agent} on ${p.host}${all > n ? ` (${n} of ${all} stores)` : ""}`;
  });
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function buildPerf(input: PerfInput): { perf: PerfReport | null; active: SkillsReport["active"] } {
  const { payloads, window, rates } = input;
  const { active, leftOut } = shares(input);
  if (!payloads.some((p) => p.perf)) return { perf: null, active: [] };

  const threads = new Map<string, Step[]>();
  const contexts = new Map<string, number>();
  for (const p of payloads) {
    for (const s of p.perf?.steps ?? []) {
      if (!inWindow(s.ts, window)) continue;
      const key = join(p.host, s.agent, s.alias, s.sessionId, s.thread);
      let of = threads.get(key);
      if (!of) threads.set(key, (of = []));
      of.push({ ...s, host: p.host });
      if (s.request !== null && s.ctx !== null) contexts.set(join(key, s.request), s.ctx);
    }
  }
  const ctxTokens = median([...contexts.values()]);
  /** R1: the text, the context read again by the requests of the load, the text kept in later requests. */
  const price: Pricer = (s) => {
    const tokens = (s.chars ?? 0) / 4;
    return {
      tokens,
      text: tokens * rates.writeUsd,
      requests: s.request === null ? 0 : (s.ctx ?? ctxTokens) * s.share * rates.readUsd,
      kept: tokens * s.after * rates.readUsd,
    };
  };

  const texts = new Map<string, string>();
  const cached: PerfInput = {
    ...input,
    text(entry) {
      let text = texts.get(entry.path);
      if (text === undefined) texts.set(entry.path, (text = input.text(entry)));
      return text;
    },
  };
  const loose: Loose = { refs: 0, searches: 0, tokens: 0, usd: 0 };
  const addLoose = (s: Step) => {
    const p = price(s);
    if (s.target === "ref") loose.refs++;
    if (s.target === "search") loose.searches++;
    loose.tokens += p.tokens;
    loose.usd += p.text + p.requests + p.kept;
  };
  const loads: LoadRow[] = [];
  for (const steps of threads.values()) {
    const waits = requestWaits(steps);
    for (const load of threadLoads(cached, steps, addLoose)) loads.push(row(load, waits, price));
  }

  const measured = MEASURED();
  const used = payloads.flatMap((p) => p.events).filter((e) => inWindow(e.ts, window));
  const unread = payloads.flatMap((p) => unreadStores(p));
  return {
    active,
    perf: {
      rates: { model: RATE_MODEL, readUsd: rates.readUsd, writeUsd: rates.writeUsd, charsPerToken: 4 },
      ctxTokens,
      loads,
      lists: lists(input),
      loose,
      unmeasured: [...new Set(used.map((e) => e.agent))].filter((a) => !measured.has(a)).sort(),
      unread: unread.sort(),
      leftOut,
      missing: payloads.filter((p) => !p.perf).map((p) => p.host),
    },
  };
}
