/**
 * Plan Task 8 [U3]. Remote enrollment via the multi-machine ssh pull (always `--local-only`, G1).
 * D (`src/core/hosts.ts`) is on main as stubs only, so the pull below reuses D's real constants and
 * HostEntry type and keeps one ssh shape; swap `defaultRunRemote` for D's `runRemote` once D is implemented.
 */
import type { HostEntry } from "../config/types";
import type { Config } from "../config/types";
import { LOCAL_ONLY_FLAG, NO_HOSTS_ENV, SSH_BASE_ARGS } from "../core/hosts";
import type { AdapterRegistry } from "../core/types";
import { collectLocalStats, readSnapshot, resolveHostName, writeSnapshot } from "./collect";
import type { CollectResult, HostState, SessionStats } from "./types";

export interface RemoteStatsRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CollectAllOpts {
  localOnly?: boolean;
  /** Test seam; default ssh. */
  runRemote?: (host: HostEntry, args: string[]) => Promise<RemoteStatsRun>;
  /** Snapshot dir; default ~/.cache/oas/stats. */
  snapshotDir?: string;
  /** Local collector; default in-process `collectLocalStats` (blocks the event loop on a cold scan). */
  collectLocal?: (host: string) => Promise<{ rows: SessionStats[]; coverage: Record<string, number> }>;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Shared ssh runner of `oas stats` and `oas usage` pulls. */
export async function defaultRunRemote(host: HostEntry, args: string[]): Promise<RemoteStatsRun> {
  const remote = [shellQuote(host.oas), ...args.map(shellQuote)].join(" ");
  const proc = Bun.spawn(["ssh", ...SSH_BASE_ARGS, host.ssh, remote], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  const stdoutP = new Response(proc.stdout).text().catch(() => "");
  const stderrP = new Response(proc.stderr).text().catch(() => "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), host.timeout_s * 1000);
  });
  const outcome = await Promise.race([proc.exited, timeout]);
  if (timer) clearTimeout(timer);
  if (outcome === "timeout") {
    // Never await the pipes: a grandchild may keep them open after ssh dies.
    try {
      proc.kill(9);
    } catch {
      // already gone
    }
    return { exitCode: 124, stdout: "", stderr: `timed out after ${host.timeout_s}s` };
  }
  const [stdout, stderr] = await Promise.all([stdoutP, stderrP]);
  return { exitCode: outcome, stdout, stderr };
}

/** Minimal shape guard: a malformed remote row must not make every later aggregation throw. */
function isRowLike(row: unknown): boolean {
  return !!row && typeof row === "object" && typeof (row as SessionStats).agent === "string" && typeof (row as SessionStats).alias === "string";
}

function coverageOf(rows: SessionStats[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const key = `${row.agent}:${row.alias}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

async function pullRemote(
  host: HostEntry,
  opts: CollectAllOpts,
): Promise<{ rows: SessionStats[]; state: HostState }> {
  const run = opts.runRemote ?? defaultRunRemote;
  let error: string;
  try {
    const res = await run(host, ["stats", LOCAL_ONLY_FLAG, "--format", "rows"]);
    if (res.exitCode === 0) {
      const parsed = JSON.parse(res.stdout);
      if (Array.isArray(parsed) && parsed.every(isRowLike)) {
        const rows = (parsed as SessionStats[]).map((r) => ({ ...r, host: host.name }));
        writeSnapshot(host.name, rows, opts.snapshotDir);
        return { rows, state: { name: host.name, state: "live", savedAt: new Date().toISOString() } };
      }
      error = "remote oas returned non-rows output";
    } else {
      error = (res.stderr.trim().split("\n")[0] || `exit ${res.exitCode}`).slice(0, 200);
    }
  } catch (e) {
    error = e instanceof SyntaxError ? "remote oas returned non-JSON output" : (e as Error).message;
  }
  const snap = readSnapshot(host.name, opts.snapshotDir);
  if (snap) {
    process.stderr.write(`oas stats: host ${host.name}: ${error}, showing snapshot from ${snap.savedAt}\n`);
    return { rows: snap.rows, state: { name: host.name, state: "stale", savedAt: snap.savedAt, error } };
  }
  process.stderr.write(`oas stats: host ${host.name}: ${error}, no snapshot\n`);
  return { rows: [], state: { name: host.name, state: "offline", savedAt: null, error } };
}

/**
 * Remote call = D pull of `<oas> stats --local-only --format rows`; success -> writeSnapshot;
 * failure / timeout / invalid JSON -> readSnapshot rows with state "stale" ("offline" + no rows when no snapshot)
 * plus one stderr line naming the host. Local host always "live".
 */
export async function collectAllStats(
  config: Config,
  registry: AdapterRegistry,
  opts: CollectAllOpts,
): Promise<CollectResult> {
  const localName = resolveHostName(config);
  const local = opts.collectLocal ? await opts.collectLocal(localName) : collectLocalStats(registry, localName);
  const rows = [...local.rows];
  const hosts: HostState[] = [{ name: localName, state: "live", savedAt: new Date().toISOString() }];
  const coverage: Record<string, Record<string, number>> = { [localName]: local.coverage };

  const remotes = (config.hosts ?? []).filter((h) => h.enabled);
  if (!opts.localOnly && !process.env[NO_HOSTS_ENV] && remotes.length > 0) {
    const pulled = await Promise.all(remotes.map((h) => pullRemote(h, opts)));
    remotes.forEach((h, i) => {
      rows.push(...pulled[i].rows);
      hosts.push(pulled[i].state);
      coverage[h.name] = coverageOf(pulled[i].rows);
    });
  }
  return { rows, hosts, coverage };
}
