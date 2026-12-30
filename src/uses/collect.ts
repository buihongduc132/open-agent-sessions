/**
 * Local + fleet collection for `oas skills`. Every store of the home is read into the ledger; remote hosts run
 * `<oas> skills --local-only --format events` over the shared ssh runner; their last good payload is kept.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config, HostEntry } from "../config/types";
import { LOCAL_ONLY_FLAG, NO_HOSTS_ENV } from "../core/hosts";
import { resolveHostName } from "../stats/collect";
import { defaultRunRemote, type RemoteStatsRun } from "../stats/hosts";
import { defaultStateDir, readLedgerLinks } from "../usage/attribute";
import { inWindow } from "../usage/window";
import { defaultUsesPath, openUseLedger } from "./ledger";
import type { MountIo } from "./mounts";
import { collectPerf } from "./perf-read";
import type { PerfPayload } from "./perf-types";
import { discoverStores, readStore, type FoundStore } from "./readers";
import type { ReadResult } from "./readers-jsonl";
import type { UseEvent, UseSource, UsesPayload } from "./types";
import type { OfflineHost } from "./report";

export interface UsesOpts {
  runRemote?: (host: HostEntry, args: string[]) => Promise<RemoteStatsRun>;
  /** Clock of the remote window (tests). */
  now?: Date;
  /** Mount table and link calls (tests). */
  io?: MountIo;
}

type Window = { since: string; until: string };

/** Peers are always pulled at least this far back, so that a saved answer serves a later, wider question. */
const PULL_DAYS = 45;

/** Events per `<agent>:<alias>`. */
function sourceCounts(events: UseEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(`${e.agent}:${e.alias}`, (counts.get(`${e.agent}:${e.alias}`) ?? 0) + 1);
  return counts;
}

/**
 * The asked window of a peer's answer, with the events of its sources counted again. An answer that starts later
 * than asked (a saved one) proves nothing before its own start.
 */
function cut(p: UsesPayload, window: Window): UsesPayload {
  const events = p.events.filter((e) => inWindow(e.ts, window));
  const counts = sourceCounts(events);
  const from = p.window?.since;
  const short = !!from && Date.parse(from) > Date.parse(window.since);
  const clamp = (date: string | null): string | null => (date && short && Date.parse(date) < Date.parse(from!) ? from! : date);
  const sources = p.sources.map((s) => ({
    ...s,
    events: counts.get(s.source) ?? 0,
    oldest: clamp(s.oldest),
    typedOldest: clamp(s.typedOldest ?? null),
  }));
  return { ...p, window, events, sources, ...(p.perf ? { perf: cutPerf(p.perf, window) } : {}) };
}

/** R12: steps by their time, thread sums and active days by their day. */
function cutPerf(perf: PerfPayload, window: Window): PerfPayload {
  const since = window.since.slice(0, 10);
  const until = window.until.slice(0, 10);
  const within = (day: string) => day >= since && day <= until;
  return {
    steps: perf.steps.filter((s) => inWindow(s.ts, window)),
    threads: perf.threads.filter((t) => within(t.day)),
    active: perf.active.filter(([, , , day]) => within(day)),
    unread: perf.unread,
  };
}

/** One payload for this machine: every store read, events of the window from the ledger. */
export function collectLocalUses(home: string, host: string, window: Window, opts: UsesOpts = {}): UsesPayload {
  const stores = discoverStores(home, opts.io);
  const uses = readUses(home, host, window, stores, opts);
  let perf: PerfPayload | null = null;
  try {
    perf = collectPerf(stores, window, defaultUsesPath(home), opts.io);
  } catch (error) {
    process.stderr.write(`oas skills: cost pass failed: ${(error as Error).message.split("\n")[0]}\n`);
  }
  return { ...uses, perf };
}

/** The use pass: round 1 of `oas skills`. */
function readUses(home: string, host: string, window: Window, stores: FoundStore[], opts: UsesOpts): UsesPayload {
  const ledger = openUseLedger(defaultUsesPath(home));
  try {
    const read = stores.map((store) => {
      let result: ReadResult;
      try {
        result = readStore(store, window.since, ledger, opts.io);
      } catch (error) {
        result = { oldest: null, failed: (error as Error).message.split("\n")[0] };
      }
      if (result.failed) process.stderr.write(`oas skills: ${store.agent}:${store.alias}: ${result.failed}\n`);
      return { source: `${store.agent}:${store.alias}`, ...result };
    });
    const events: UseEvent[] = ledger.events(window.since, window.until).map((e) => ({ ...e, host }));
    const counts = sourceCounts(events);
    const sources: UseSource[] = read.map((r) => ({
      host,
      source: r.source,
      oldest: r.oldest,
      typedOldest: r.typedOldest ?? null,
      events: counts.get(r.source) ?? 0,
      failed: r.failed,
    }));
    const sessions = new Set(events.map((e) => e.sessionId));
    const links = readLedgerLinks(defaultStateDir(home)).links.filter(([sid]) => sessions.has(sid));
    return { host, window, events, sources, links };
  } finally {
    ledger.close();
  }
}

function isPayload(v: unknown): v is UsesPayload {
  const p = v as UsesPayload;
  return !!p && typeof p === "object" && Array.isArray(p.events) && Array.isArray(p.sources) && Array.isArray(p.links);
}

/** Restamp every row with the configured host name (the remote may call itself something else). */
function restamp(p: UsesPayload, name: string): UsesPayload {
  return {
    ...p,
    host: name,
    events: p.events.map((e) => ({ ...e, host: name })),
    sources: p.sources.map((s) => ({ ...s, host: name })),
  };
}

const savedPath = (home: string, name: string) => join(home, ".cache", "oas", "uses", `${encodeURIComponent(name)}.json`);

function save(path: string, payload: UsesPayload): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), payload }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (error) {
    process.stderr.write(`oas skills: ${path} not written (${(error as Error).message})\n`);
  }
}

function load(path: string): { savedAt: string; payload: UsesPayload } | null {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    return typeof saved?.savedAt === "string" && isPayload(saved.payload) ? saved : null;
  } catch {
    return null;
  }
}

async function pull(run: NonNullable<UsesOpts["runRemote"]>, host: HostEntry, args: string[]): Promise<UsesPayload | { error: string }> {
  try {
    const res = await run(host, args);
    if (res.exitCode !== 0) return { error: (res.stderr.trim().split("\n")[0] || `exit ${res.exitCode}`).slice(0, 200) };
    const parsed = JSON.parse(res.stdout);
    return isPayload(parsed) ? restamp(parsed, host.name) : { error: "remote oas returned no uses payload" };
  } catch (e) {
    return { error: e instanceof SyntaxError ? "remote oas returned non-JSON output" : (e as Error).message || "remote pull failed" };
  }
}

/** Local payload first, then every enabled remote in config order; a silent host -> saved payload or `offline`. */
export async function collectFleetUses(
  config: Config,
  home: string,
  window: Window,
  opts: UsesOpts = {},
): Promise<{ payloads: UsesPayload[]; offline: OfflineHost[] }> {
  // The local read is synchronous: done before ssh starts, so no remote timeout can fire during it.
  const payloads = [collectLocalUses(home, resolveHostName(config), window, opts)];
  const offline: OfflineHost[] = [];
  const remotes = (config.hosts ?? []).filter((h) => h.enabled);
  if (process.env[NO_HOSTS_ENV] || remotes.length === 0) return { payloads, offline };
  const run = opts.runRemote ?? defaultRunRemote;
  const now = opts.now ?? new Date();
  const floor = new Date(now.getTime() - PULL_DAYS * 86_400_000).toISOString();
  const since = Date.parse(window.since) < Date.parse(floor) ? window.since : floor;
  const args = ["skills", LOCAL_ONLY_FLAG, "--format", "events", "--since", since, "--until", now.toISOString()];
  const results = await Promise.all(remotes.map((h) => pull(run, h, args)));
  remotes.forEach((h, i) => {
    const r = results[i];
    const path = savedPath(home, h.name);
    if (!("error" in r)) {
      save(path, r);
      payloads.push(cut(r, window));
      return;
    }
    const saved = load(path);
    // the records of a saved answer end where its window ends
    const savedAt = saved && (saved.payload.window?.until ?? saved.savedAt);
    process.stderr.write(`oas skills: host ${h.name}: ${r.error}${savedAt ? `, using its records up to ${savedAt}` : ""}\n`);
    if (saved) payloads.push(cut(restamp(saved.payload, h.name), window));
    offline.push({ name: h.name, error: r.error, ...(savedAt ? { savedAt } : {}) });
  });
  return { payloads, offline };
}
