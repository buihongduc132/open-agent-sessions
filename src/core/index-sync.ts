/**
 * oas-index-sync T3/T4: sync engine + replica read/filter. The replica is a per-host JSON file
 * in a dir SEPARATE from the v1 live cache. Scaffold shells: GREEN implements
 * (contract: flow/plans/2026-12-07-index-sync.md).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { HostEntry } from "../config/types";
import type { PullOpts } from "./hosts";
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
export function readReplica(_host: string, _dir?: string): { rows: SessionSummary[]; ts: string } | null {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync readReplica");
}

/** Pure filter, order preserved, never throws on regex chars or rows without snippet. */
export function filterReplicaRows(_rows: SessionSummary[], _query: ReplicaQuery): SessionSummary[] {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync filterReplicaRows");
}

/** First present flag of REPLICA_UNSUPPORTED_FLAGS as "--<name>" (parsed-options keys, no dashes), else null. */
export function replicaUnsupportedFlag(_options: Record<string, unknown>): string | null {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync replicaUnsupportedFlag");
}

/** `<1h` -> `<N>m`, `<24h` -> `<N>h`, else `<N>d` (floored, never negative). `now` = epoch ms, default Date.now(). */
export function ageText(_ts: string, _now?: number): string {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync ageText");
}

/** Sync one host into the replica dir (opts.cacheDir default defaultReplicaDir()). Never throws. */
export async function syncHost(_host: HostEntry, _opts?: PullOpts): Promise<SyncResult> {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync syncHost");
}

/** Parallel syncHost, result order = input order. Never throws. */
export async function syncHosts(_hosts: HostEntry[], _opts?: PullOpts): Promise<SyncResult[]> {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync syncHosts");
}
