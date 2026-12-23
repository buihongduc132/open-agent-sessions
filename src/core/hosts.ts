/**
 * oas-multi-machine T2: ssh host pull, cache, merge. ONLY module that spawns ssh.
 * All function bodies are scaffold stubs; GREEN implements them (see contract in
 * flow/plans/2026-12-07-multi-machine.md).
 */
import type { HostEntry } from "../config/types";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
  | { host: string; ok: true; rows: SessionSummary[]; /** Remote exited non-zero but printed valid JSON. */ warning?: string }
  | { host: string; ok: false; error: string; cache?: { rows: SessionSummary[]; ts: string }; /** Local timer, or remote `timeout` (124 / 137). */ timedOut?: true };

export interface PullOpts {
  /** Default ~/.cache/oas/hosts (see defaultCacheDir). */
  cacheDir?: string;
  /** Default "ssh" resolved via PATH (tests inject a shim). */
  sshBin?: string;
  /** Clock for the sync backoff, epoch ms (tests inject one). Default Date.now. */
  now?: () => number;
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
  // --- oas-index-sync: final user-visible strings, pinned by tests [U2] ---
  /** sync ok line (stdout). */
  synced: (name: string, rows: number, seconds: number): string => `${name}: synced ${rows} rows in ${seconds}s`,
  /** sync fail line, old replica kept (any pull failure: 255, 127, bad JSON, 124). */
  syncFailed: (name: string, ts: string): string => `host ${name}: unreachable, replica from ${ts} kept`,
  /** sync fail line, no replica ever written. */
  noReplicaYet: (name: string): string => `host ${name}: unreachable, no replica yet`,
  syncRunning: (name: string): string => `host ${name}: sync already running, skipped`,
  backedOff: (name: string, timeouts: number, minutes: number, stateFile: string): string =>
    `host ${name}: backed off after ${timeouts} timeouts, next try in ${minutes}m (reset: delete ${stateFile})`,
  /** pullHost ok but replica file missing/stale after the pull. */
  notWritten: (name: string): string => `host ${name}: replica not written, sync failed`,
  /** Remote oas ignores --with-snippet (no row has a `snippet` key). */
  noSnippetSupport: (name: string): string =>
    `host ${name}: update oas there for text search; synced titles only`,
  /** list/search stderr when a selected host has no replica file. */
  notSynced: (name: string): string => `host ${name}: not synced yet, run oas sync`,
  /** list/search on replica path with a live-only flag; `flag` includes the leading "--". */
  replicaNeedsLive: (flag: string): string => `${flag} needs live data, add --fresh`,
  /** read/detail when the body host is unreachable (255) or timed out (124). */
  bodyNotSynced: (host: string): string => `session body lives on ${host}, not synced (host unreachable)`,
  /** `oas sync` with no enabled hosts (stdout, exit 0). */
  noHosts: (): string => "no hosts configured",
};

/** `~/.cache/oas/hosts` (honours XDG_CACHE_HOME when set). */
export function defaultCacheDir(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".cache");
  return join(base, "oas", "hosts");
}

/** Remote env prefix so `#!/usr/bin/env bun` scripts resolve bun in $HOME/.bun/bin. */
const REMOTE_PATH_PREFIX = 'PATH="$HOME/.bun/bin:$PATH"';

/** Seconds between remote SIGTERM and SIGKILL (coreutils `timeout -k`). */
const REMOTE_KILL_GRACE_S = 10;

/** POSIX single-quote escaper: wraps in '...', turns each ' into '\'' . Safe for `sh -c`. [G6] */
export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * ssh argv: ["ssh", ...SSH_BASE_ARGS, host.ssh, "PATH prefix + timeout -k 10 <timeout_s> + <quoted host.oas> <quoted sub...> --local-only <quoted args...>"].
 * `args` must not already contain --local-only/--host (caller strips). [G1] [G2] [G6]
 */
export function buildRemoteCommand(host: HostEntry, sub: string[], args: string[]): string[] {
  // Non-interactive ssh PATH lacks bun's default user install dir; the remote shell expands $HOME/$PATH.
  // Remote self-timeout: killing local ssh does NOT kill the remote command (no tty, no SIGHUP);
  // without this each timed-out pull leaks an orphan oas on the host (main2 OOM 2026-12-08).
  const parts = [
    REMOTE_PATH_PREFIX,
    `timeout -k ${REMOTE_KILL_GRACE_S} ${Math.max(1, Math.floor(host.timeout_s))}`,
    shellQuote(host.oas),
    ...sub.map(shellQuote),
    LOCAL_ONLY_FLAG,
    ...args.map(shellQuote),
  ];
  return ["ssh", ...SSH_BASE_ARGS, host.ssh, parts.join(" ")];
}

/** Raw passthrough run (used by T4 read/detail). Kills ssh after host.timeout_s. */
export async function runRemote(
  host: HostEntry,
  sub: string[],
  args: string[],
  opts?: PullOpts,
): Promise<RemoteRun> {
  const argv = buildRemoteCommand(host, sub, args);
  argv[0] = opts?.sshBin ?? "ssh";
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env as Record<string, string> });
  } catch (err) {
    return { exitCode: 127, stdout: "", stderr: String((err as Error).message ?? err) };
  }

  const stdoutP = new Response(proc.stdout as ReadableStream).text().catch(() => "");
  const stderrP = new Response(proc.stderr as ReadableStream).text().catch(() => "");

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), host.timeout_s * 1000);
  });
  const outcome = await Promise.race([proc.exited, timeout]);
  if (timer) clearTimeout(timer);

  if (outcome === "timeout") {
    // Do not await the pipes: a grandchild may keep them open after ssh dies.
    try {
      proc.kill(9);
    } catch {
      // already gone
    }
    return { exitCode: 124, stdout: "", stderr: hostMsg.timedOut(host.name, host.timeout_s) };
  }
  const [stdout, stderr] = await Promise.all([stdoutP, stderrP]);
  return { exitCode: outcome, stdout, stderr };
}

function cachePath(name: string, dir: string): string {
  return join(dir, `${name.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

/** Returns cached rows + ISO ts, or null when absent/unreadable. */
export function readCache(name: string, dir?: string): { rows: SessionSummary[]; ts: string } | null {
  try {
    const path = cachePath(name, dir ?? defaultCacheDir());
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { ts?: unknown; rows?: unknown };
    if (typeof parsed.ts !== "string" || !Array.isArray(parsed.rows)) return null;
    return { rows: parsed.rows as SessionSummary[], ts: parsed.ts };
  } catch {
    return null;
  }
}

/** Writes `<dir>/<name>.json` mode 0600 (dir 0700). Metadata rows only. [G10] */
export function writeCache(name: string, rows: SessionSummary[], dir?: string): void {
  const target = dir ?? defaultCacheDir();
  mkdirSync(target, { recursive: true, mode: CACHE_DIR_MODE });
  try {
    // drop group/other bits only; never re-grant owner write on a read-only dir [C21]
    chmodSync(target, statSync(target).mode & CACHE_DIR_MODE);
  } catch {
    // not owner of a pre-existing dir: leave as is
  }
  const path = cachePath(name, target);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ts: new Date().toISOString(), rows }), { mode: CACHE_FILE_MODE });
  chmodSync(tmp, CACHE_FILE_MODE);
  renameSync(tmp, path);
}

function parseRows(stdout: string): SessionSummary[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? (parsed as SessionSummary[]) : null;
  } catch {
    return null;
  }
}

/** Pull one host: ssh runner + JSON parse + tag `host` + cache write/fallback. Never throws. */
export async function pullHost(
  host: HostEntry,
  sub: string[],
  args: string[],
  opts?: PullOpts,
): Promise<HostResult> {
  const run = await runRemote(host, sub, args, opts);
  const parsed = parseRows(run.stdout);

  if (parsed) {
    const rows = parsed.map((row) => ({ ...row, host: host.name }));
    try {
      writeCache(host.name, rows, opts?.cacheDir);
    } catch {
      // cache is best effort; live rows still returned
    }
    const result: HostResult = { host: host.name, ok: true, rows };
    if (run.exitCode !== 0) {
      result.warning = `${host.name}: remote oas exited with code ${run.exitCode}`;
    }
    return result;
  }

  if (run.exitCode === 0) {
    return { host: host.name, ok: false, error: hostMsg.nonJson(host.name) };
  }

  let error: string;
  if (run.exitCode === 124 && run.stderr.includes(hostMsg.timedOut(host.name, host.timeout_s))) {
    error = hostMsg.timedOut(host.name, host.timeout_s);
  } else if (run.exitCode === 255) {
    error = hostMsg.unreachable(host.name);
  } else {
    error = `${host.name}: remote oas exited with code ${run.exitCode}`;
  }
  const cache = readCache(host.name, opts?.cacheDir) ?? undefined;
  const timedOut = run.exitCode === 124 || run.exitCode === 137 ? ({ timedOut: true } as const) : {};
  return { host: host.name, ok: false, error, ...(cache ? { cache } : {}), ...timedOut };
}

/** Parallel pullHost over all hosts; result order = input order. Never throws. */
export async function pullHosts(
  hosts: HostEntry[],
  sub: string[],
  args: string[],
  opts?: PullOpts,
): Promise<HostResult[]> {
  return Promise.all(
    hosts.map((host) =>
      pullHost(host, sub, args, opts).catch(
        (err): HostResult => ({ host: host.name, ok: false, error: `${host.name}: ${String((err as Error)?.message ?? err)}` }),
      ),
    ),
  );
}

function ts(row: SessionSummary): number {
  const t = Date.parse(row.updated_at);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Merge local rows (already tagged by caller) + remote results: stale cache rows get stale:true,
 * sort updated_at desc, then slice to `limit` (undefined or 0 = all). No dedupe [G3].
 * warnings = one stderr line per failed host (hostMsg.warning / hostMsg.staleCache).
 */
export function mergeRows(
  local: SessionSummary[],
  results: HostResult[],
  limit?: number,
): { rows: SessionSummary[]; warnings: string[] } {
  const rows: SessionSummary[] = [...local];
  const warnings: string[] = [];
  for (const result of results) {
    if (result.ok) {
      rows.push(...result.rows);
      if (result.warning) warnings.push(hostMsg.warning(result.warning));
    } else if (result.cache) {
      rows.push(...result.cache.rows.map((row) => ({ ...row, host: result.host, stale: true })));
      warnings.push(hostMsg.staleCache(result.host, result.cache.ts));
    } else {
      warnings.push(hostMsg.warning(result.error));
    }
  }
  rows.sort((a, b) => ts(b) - ts(a));
  const capped = limit !== undefined && limit > 0 ? rows.slice(0, limit) : rows;
  return { rows: capped, warnings };
}
