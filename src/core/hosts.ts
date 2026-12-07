/**
 * oas-multi-machine T2: ssh host pull, cache, merge. ONLY module that spawns ssh.
 * All function bodies are scaffold stubs; GREEN implements them (see contract in
 * flow/plans/2026-12-07-multi-machine.md).
 */
import type { HostEntry } from "../config/types";
import type { SessionSummary } from "./types";

/** ssh flags, exactly, in this order [G1]. */
export const SSH_BASE_ARGS: readonly string[] = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];

/** Flag appended to EVERY remote oas call (no fan-out loop) [G1]. */
export const LOCAL_ONLY_FLAG = "--local-only";

/** Env var that disables host pulling. */
export const NO_HOSTS_ENV = "OAS_NO_HOSTS";

/** Cache file mode / dir mode [G10]. */
export const CACHE_FILE_MODE = 0o600;
export const CACHE_DIR_MODE = 0o700;

export type HostResult =
  | { host: string; ok: true; rows: SessionSummary[] }
  | { host: string; ok: false; error: string; cache?: { rows: SessionSummary[]; ts: string } };

export interface PullOpts {
  /** Default ~/.cache/oas/hosts (see defaultCacheDir). */
  cacheDir?: string;
  /** Default "ssh" resolved via PATH (tests inject a shim). */
  sshBin?: string;
}

export interface RemoteRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** User-facing host messages. Exact strings are pinned by tests [G5] [G7] [G8]. */
export const hostMsg = {
  /** ok:false error text (no "host " prefix). */
  nonJson: (name: string): string => `${name}: remote oas returned non-JSON output`,
  unreachable: (name: string): string => `${name}: unreachable`,
  timedOut: (name: string, seconds: number): string => `${name}: timed out after ${seconds}s`,
  /** stderr warning line: "host " + error. */
  warning: (error: string): string => `host ${error}`,
  /** stderr warning when cache rows are shown. */
  staleCache: (name: string, ts: string): string => `host ${name}: unreachable, showing cache from ${ts}`,
  unknownHost: (name: string, configured: string[]): string =>
    `unknown host "${name}"; configured hosts: ${configured.join(", ")}`,
  /** read/detail local miss with hosts configured [C10]. */
  idNotOnLocal: (names: string[]): string => `id not on local; try --host ${names.join("|")}`,
};

/** `~/.cache/oas/hosts` (honours XDG_CACHE_HOME when set). */
export function defaultCacheDir(): string {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine defaultCacheDir");
}

/** POSIX single-quote escaper: wraps in '...', turns each ' into '\'' . Safe for `sh -c`. [G6] */
export function shellQuote(_arg: string): string {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine shellQuote");
}

/**
 * ssh argv: ["ssh", ...SSH_BASE_ARGS, host.ssh, "<quoted host.oas> <quoted sub...> --local-only <quoted args...>"].
 * `args` must not already contain --local-only/--host (caller strips). [G1] [G2] [G6]
 */
export function buildRemoteCommand(_host: HostEntry, _sub: string[], _args: string[]): string[] {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine buildRemoteCommand");
}

/** Raw passthrough run (used by T4 read/detail). Kills ssh after host.timeout_s. */
export async function runRemote(
  _host: HostEntry,
  _sub: string[],
  _args: string[],
  _opts?: PullOpts,
): Promise<RemoteRun> {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine runRemote");
}

/** Returns cached rows + ISO ts, or null when absent/unreadable. */
export function readCache(_name: string, _dir?: string): { rows: SessionSummary[]; ts: string } | null {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine readCache");
}

/** Writes `<dir>/<name>.json` mode 0600 (dir 0700). Metadata rows only. [G10] */
export function writeCache(_name: string, _rows: SessionSummary[], _dir?: string): void {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine writeCache");
}

/** Pull one host: ssh runner + JSON parse + tag `host` + cache write/fallback. Never throws. */
export async function pullHost(
  _host: HostEntry,
  _sub: string[],
  _args: string[],
  _opts?: PullOpts,
): Promise<HostResult> {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine pullHost");
}

/** Parallel pullHost over all hosts; result order = input order. Never throws. */
export async function pullHosts(
  _hosts: HostEntry[],
  _sub: string[],
  _args: string[],
  _opts?: PullOpts,
): Promise<HostResult[]> {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine pullHosts");
}

/**
 * Merge local rows (already tagged by caller) + remote results: stale cache rows get stale:true,
 * sort updated_at desc, then slice to `limit` (undefined or 0 = all). No dedupe [G3].
 * warnings = one stderr line per failed host (hostMsg.warning / hostMsg.staleCache).
 */
export function mergeRows(
  _local: SessionSummary[],
  _results: HostResult[],
  _limit?: number,
): { rows: SessionSummary[]; warnings: string[] } {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine mergeRows");
}
