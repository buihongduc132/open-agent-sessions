/**
 * oas-index-sync T3/T4: sync engine + replica read/filter. The replica is a per-host JSON file
 * in a dir SEPARATE from the v1 live cache. Scaffold shells: GREEN implements
 * (contract: flow/plans/2026-12-07-index-sync.md).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { HostEntry } from "../config/types";
import { hostMsg, pullHost, readCache } from "./hosts";
import type { PullOpts } from "./hosts";
import { acquireSyncLock, activeBackoff, recordSyncResult } from "./sync-guard";
import type { SessionSummary } from "./types";

/** Flags the replica path cannot honour (replica rows carry no parent id). Names without "--". */
export const REPLICA_UNSUPPORTED_FLAGS = ["roots-only", "sub-only", "children-of"] as const;

/** Result of syncing one host. `line` = exact stdout text for that host (may hold 2 lines). */
export interface SyncResult {
  host: string;
  ok: boolean;
  line: string;
  rows?: number;
}

/** Filter for replica rows. All fields optional; absent = no constraint. */
export interface ReplicaQuery {
  /** Case-insensitive substring over id, title, agent, alias, snippet (no regex). */
  q?: string;
  /** Same matcher as q; both given = both must match. */
  text?: string;
  agent?: string;
  alias?: string;
  /** Inclusive lower bound on updated_at (epoch ms). */
  sinceMs?: number;
  /** Inclusive upper bound on updated_at (epoch ms). */
  untilMs?: number;
}

/** `~/.cache/oas/index` (honours XDG_CACHE_HOME). */
export function defaultReplicaDir(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".cache");
  return join(base, "oas", "index");
}

/** Replica file for `host` or null when absent/unreadable/invalid. Rows are returned as stored (host set, snippet maybe absent). */
export function readReplica(host: string, dir?: string): { rows: SessionSummary[]; ts: string } | null {
  return readCache(host, dir ?? defaultReplicaDir());
}

function matches(row: SessionSummary, needle: string): boolean {
  const n = needle.toLowerCase();
  return [row.id, row.title, row.agent, row.alias, row.snippet].some(
    (f) => typeof f === "string" && f.toLowerCase().includes(n),
  );
}

/** Pure filter, order preserved, never throws on regex chars or rows without snippet. */
export function filterReplicaRows(rows: SessionSummary[], query: ReplicaQuery): SessionSummary[] {
  return rows.filter((row) => {
    if (query.q && !matches(row, query.q)) return false;
    if (query.text && !matches(row, query.text)) return false;
    if (query.agent && row.agent !== query.agent) return false;
    if (query.alias && row.alias !== query.alias) return false;
    if (query.sinceMs !== undefined || query.untilMs !== undefined) {
      const t = Date.parse(row.updated_at);
      if (Number.isNaN(t)) return false;
      if (query.sinceMs !== undefined && t < query.sinceMs) return false;
      if (query.untilMs !== undefined && t > query.untilMs) return false;
    }
    return true;
  });
}

/** First present flag of REPLICA_UNSUPPORTED_FLAGS as "--<name>" (parsed-options keys, no dashes), else null. */
export function replicaUnsupportedFlag(options: Record<string, unknown>): string | null {
  for (const name of REPLICA_UNSUPPORTED_FLAGS) {
    const v = options[name];
    if (v !== undefined && v !== false) return `--${name}`;
  }
  return null;
}

/** `<1h` -> `<N>m`, `<24h` -> `<N>h`, else `<N>d` (floored, never negative). `now` = epoch ms, default Date.now(). */
export function ageText(ts: string, now: number = Date.now()): string {
  const t = Date.parse(ts);
  const ms = Number.isNaN(t) ? 0 : Math.max(0, now - t);
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Pull one host and write its replica. Caller holds the host lock. */
async function pullReplica(host: HostEntry, dir: string, opts?: PullOpts): Promise<SyncResult> {
  const start = Date.now();
  try {
    const pull = await pullHost(
      host,
      ["session", "list"],
      ["--format", "json", "--limit", "0", "--with-snippet"],
      { ...opts, cacheDir: dir },
    );
    recordSyncResult(dir, host.name, !pull.ok && pull.timedOut === true, (opts?.now ?? Date.now)());
    if (!pull.ok) {
      const prior = readReplica(host.name, dir);
      return {
        host: host.name,
        ok: false,
        line: prior ? hostMsg.syncFailed(host.name, prior.ts) : hostMsg.noReplicaYet(host.name),
      };
    }
    const replica = readReplica(host.name, dir);
    if (!replica || Date.parse(replica.ts) < start) {
      return { host: host.name, ok: false, line: hostMsg.notWritten(host.name) };
    }
    const seconds = Math.round(((Date.now() - start) / 1000) * 10) / 10;
    let line = hostMsg.synced(host.name, replica.rows.length, seconds);
    if (
      replica.rows.length > 0 &&
      !replica.rows.some((r) => Object.prototype.hasOwnProperty.call(r, "snippet"))
    ) {
      line += `\n${hostMsg.noSnippetSupport(host.name)}`;
    }
    return { host: host.name, ok: true, line, rows: replica.rows.length };
  } catch {
    return { host: host.name, ok: false, line: hostMsg.notWritten(host.name) };
  }
}

/**
 * Sync one host into the replica dir (opts.cacheDir default defaultReplicaDir()), unless a sync
 * of that host already runs or the host is backed off after repeated timeouts. Never throws.
 */
export async function syncHost(host: HostEntry, opts?: PullOpts): Promise<SyncResult> {
  const dir = opts?.cacheDir ?? defaultReplicaDir();
  const release = acquireSyncLock(dir, host.name);
  if (!release) return { host: host.name, ok: false, line: hostMsg.syncRunning(host.name) };
  try {
    const backoff = activeBackoff(dir, host.name, (opts?.now ?? Date.now)());
    if (backoff) {
      const minutes = Math.ceil(backoff.remainingMs / 60000);
      const line = hostMsg.backedOff(host.name, backoff.timeouts, minutes, backoff.stateFile);
      return { host: host.name, ok: false, line };
    }
    return await pullReplica(host, dir, opts);
  } finally {
    release();
  }
}

/** Parallel syncHost, result order = input order. Never throws. */
export async function syncHosts(hosts: HostEntry[], opts?: PullOpts): Promise<SyncResult[]> {
  return Promise.all(
    hosts.map((h) =>
      syncHost(h, opts).catch(
        (): SyncResult => ({ host: h.name, ok: false, line: hostMsg.notWritten(h.name) }),
      ),
    ),
  );
}
