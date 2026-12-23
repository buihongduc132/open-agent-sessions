/**
 * Per-host guard for `oas sync` (issue #72): one pull per host at a time, and backoff
 * after repeated timeouts. It lives in code, so it covers every caller, not only cron.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Consecutive timeouts before the host is backed off. */
const BACKOFF_AFTER = 3;
const BACKOFF_BASE_MS = 10 * 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

interface SyncState {
  timeouts: number;
  lastMs: number;
}

export interface Backoff {
  timeouts: number;
  remainingMs: number;
  stateFile: string;
}

function hostFile(dir: string, host: string, suffix: string): string {
  return join(dir, `${host.replace(/[^A-Za-z0-9._-]/g, "_")}${suffix}`);
}

/**
 * Returns the release function, or null when another sync holds the host.
 * The lock is a SQLite exclusive transaction: an OS file lock that the kernel frees when the
 * process dies, so there is no stale lock to detect. A lock file that cannot be used at all
 * does not block the sync.
 */
export function acquireSyncLock(dir: string, host: string): (() => void) | null {
  let db: Database | undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    db = new Database(hostFile(dir, host, ".lock.db"));
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN EXCLUSIVE");
    const held = db;
    return () => held.close();
  } catch (error) {
    db?.close();
    return (error as { code?: string }).code === "SQLITE_BUSY" ? null : () => {};
  }
}

function readState(path: string): SyncState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SyncState>;
    const { timeouts, lastMs } = parsed;
    // JSON can yield Infinity (1e309), which would back the host off forever.
    if (Number.isFinite(timeouts) && Number.isFinite(lastMs)) {
      return { timeouts: timeouts as number, lastMs: lastMs as number };
    }
  } catch {
    // absent or corrupt = no failures
  }
  return { timeouts: 0, lastMs: 0 };
}

/** The active backoff for `host`, or null when a pull may run now. */
export function activeBackoff(dir: string, host: string, now: number): Backoff | null {
  const stateFile = hostFile(dir, host, ".sync-state.json");
  const { timeouts, lastMs } = readState(stateFile);
  if (timeouts < BACKOFF_AFTER) return null;
  const delay = Math.min(BACKOFF_BASE_MS * 2 ** (timeouts - BACKOFF_AFTER), BACKOFF_MAX_MS);
  const remainingMs = lastMs + delay - now;
  return remainingMs > 0 ? { timeouts, remainingMs, stateFile } : null;
}

/** A timeout raises the count; any other outcome resets it. Best effort. */
export function recordSyncResult(dir: string, host: string, timedOut: boolean, now: number): void {
  const path = hostFile(dir, host, ".sync-state.json");
  try {
    if (!timedOut) {
      rmSync(path, { force: true });
      return;
    }
    const state: SyncState = { timeouts: readState(path).timeouts + 1, lastMs: now };
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
  } catch {
    // unwritable replica dir: syncHost reports that on its own
  }
}
