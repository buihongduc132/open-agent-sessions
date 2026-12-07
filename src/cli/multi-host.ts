/**
 * oas-multi-machine T3/T4: CLI glue for multi-host list/search/read/detail.
 * bin/oas only calls these (testable without spawning bin/oas itself).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Config, HostEntry } from "../config/types";
import type { SessionSummary } from "../core/types";
import type { PullOpts } from "../core/hosts";
import type { ReplicaQuery } from "../core/index-sync";
import {
  hostMsg,
  mergeRows,
  NO_HOSTS_ENV,
  pullHosts,
  runRemote,
} from "../core/hosts";
import { formatSessionsJson } from "./formatters/json";
import { formatSessionRow, formatSessionRowSimple } from "./formatters/text";

export interface MultiHostResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Options of runMultiHost (oas-index-sync adds fresh/filter/replicaDir). */
export interface RunMultiHostOpts {
  host?: string;
  format?: "text" | "json";
  limit?: number;
  /** true = v1 live ssh fan-out, unchanged. false/unset = TARGET replica path (scaffold still runs v1; GREEN switches): local rows + replica rows, ZERO ssh [Q3] [G6]. */
  fresh?: boolean;
  /** Replica-path filter (bin/oas converts --q/--text/--agent/--alias/--last/--since/--until). Ignored when fresh. */
  filter?: ReplicaQuery;
  /** Replica dir override for tests. Default defaultReplicaDir(). */
  replicaDir?: string;
}

export interface HostSelection {
  /** Hosts to ssh into (enabled, filtered by --host). */
  hosts: HostEntry[];
  /** Include local rows (false only for `--host <remote>`). */
  includeLocal: boolean;
}

const REPO_ROOT = join(import.meta.dir, "..", "..");

/** `--version` text: "<package.json version> <git short sha>" (sha "unknown" when no git). */
export function versionString(): string {
  let version = "unknown";
  try {
    version = (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    // keep "unknown"
  }
  let sha = "unknown";
  try {
    sha = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || "unknown";
  } catch {
    // keep "unknown"
  }
  return `${version} ${sha}`;
}

function envDisabled(env: Record<string, string | undefined>): boolean {
  const value = env[NO_HOSTS_ENV];
  return value !== undefined && value !== "" && value !== "0";
}

function enabledHosts(config: Config): HostEntry[] {
  return (config.hosts ?? []).filter((h) => h.enabled);
}

/**
 * True when multi-host applies: config.hosts has enabled entries AND !localOnly AND env OAS_NO_HOSTS unset.
 * C13: false => caller keeps today's code path untouched.
 */
export function multiHostActive(
  config: Config,
  opts: { localOnly: boolean; env?: Record<string, string | undefined> },
): boolean {
  if (opts.localOnly) return false;
  if (envDisabled(opts.env ?? process.env)) return false;
  return enabledHosts(config).length > 0;
}

/**
 * Resolve `--host <name|local|all>` (undefined = all). `local` => hosts [], includeLocal true.
 * Unknown name => throws Error(hostMsg.unknownHost(name, configuredNames)) [C12].
 */
export function selectHosts(config: Config, hostOpt: string | undefined): HostSelection {
  if (hostOpt === undefined || hostOpt === "all") {
    return { hosts: enabledHosts(config), includeLocal: true };
  }
  if (hostOpt === "local") {
    return { hosts: [], includeLocal: true };
  }
  const configured = config.hosts ?? [];
  const found = configured.find((h) => h.name === hostOpt);
  if (!found) {
    throw new Error(hostMsg.unknownHost(hostOpt, configured.map((h) => h.name)));
  }
  return { hosts: [found], includeLocal: false };
}

/** Remove `--format <v>` from args; return remaining args and the requested format. */
function takeFormat(args: string[]): { rest: string[]; format?: string } {
  const rest: string[] = [];
  let format: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--format" && i + 1 < args.length) {
      format = args[i + 1];
      i += 1;
    } else {
      rest.push(args[i]);
    }
  }
  return { rest, format };
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function localRows(
  sub: string[],
  args: string[],
  config: Config,
): Promise<{ rows: SessionSummary[]; stderr: string; exitCode: number }> {
  const proc = Bun.spawn(
    [process.execPath, join(REPO_ROOT, "bin", "oas"), ...sub, ...args, "--format", "json", "--local-only"],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { rows: [], stderr: stderr || stdout, exitCode: exitCode === 0 ? 1 : exitCode };
  }
  if (!Array.isArray(parsed)) {
    return { rows: [], stderr: stderr || stdout, exitCode: exitCode === 0 ? 1 : exitCode };
  }
  const name = config.host_name ?? hostname();
  const rows = (parsed as SessionSummary[]).map((row) => ({ ...row, host: name }));
  return { rows, stderr, exitCode };
}

/**
 * list/search fan-out. Local rows = spawn `process.execPath <bin/oas> <sub> <args> --local-only --format json`,
 * tagged host = config.host_name ?? os.hostname(); remote via pullHosts; mergeRows; render json (plain array)
 * or text (formatSessionRow with host tag). `args` carry user flags minus --host/--local-only;
 * --limit forwarded unchanged AND re-applied after merge [G4]. exitCode 0 even when hosts fail [G7].
 */
export async function runMultiHost(
  sub: string[],
  args: string[],
  config: Config,
  opts?: RunMultiHostOpts,
): Promise<MultiHostResult> {
  let selection: HostSelection;
  try {
    selection = selectHosts(config, opts?.host);
  } catch (err) {
    return { stdout: "", stderr: `${(err as Error).message}\n`, exitCode: 1 };
  }

  const { rest, format: argFormat } = takeFormat(args);
  const format = opts?.format ?? (argFormat === "json" ? "json" : "text");
  const remoteArgs = [...rest, "--format", "json"];

  const [local, remote] = await Promise.all([
    selection.includeLocal
      ? localRows(sub, rest, config)
      : Promise.resolve({ rows: [] as SessionSummary[], stderr: "", exitCode: 0 }),
    pullHosts(selection.hosts, sub, remoteArgs),
  ]);

  if (local.exitCode !== 0 && local.rows.length === 0) {
    return { stdout: "", stderr: local.stderr, exitCode: local.exitCode };
  }

  const merged = mergeRows(local.rows, remote, opts?.limit);
  const stderr = merged.warnings.map((w) => `${w}\n`).join("");

  let stdout: string;
  if (format === "json") {
    stdout = formatSessionsJson(merged.rows);
  } else if (merged.rows.length === 0) {
    stdout = "No sessions found.\n";
  } else {
    const isSearch = sub[sub.length - 1] === "search";
    const full = hasFlag(rest, "--full");
    const showAlias = hasFlag(rest, "--show-alias");
    stdout =
      merged.rows
        .map((row) => (isSearch ? formatSessionRowSimple(row) : formatSessionRow(row, { full, showAlias })))
        .join("\n") + "\n";
  }
  return { stdout, stderr, exitCode: 0 };
}

/**
 * `oas sync [--host NAME]`: selectHosts (hosts only, never local) + syncHosts; stdout = one `line` per host
 * (hostMsg.noHosts() when no enabled host, exit 0); exit 1 when any result ok:false; unknown host exit 1.
 * oas-index-sync T5 shell, GREEN implements.
 */
export async function runSync(
  _config: Config,
  _opts?: { host?: string },
  _pull?: PullOpts,
): Promise<MultiHostResult> {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync runSync");
}

/**
 * read/detail passthrough for `--host <name>` (name != local): runRemote(host, ["session", sub], args)
 * and return its stdout/stderr/exitCode verbatim. Unknown host => exit 1 + hostMsg.unknownHost [C12].
 */
export async function runRemoteSession(
  sub: "read" | "detail",
  args: string[],
  config: Config,
  hostName: string,
): Promise<MultiHostResult> {
  const configured = config.hosts ?? [];
  const host = configured.find((h) => h.name === hostName);
  if (!host) {
    return {
      stdout: "",
      stderr: `${hostMsg.unknownHost(hostName, configured.map((h) => h.name))}\n`,
      exitCode: 1,
    };
  }
  return runRemote(host, ["session", sub], args);
}

/** Hint appended when local read/detail misses and hosts are configured; null when none configured [C10]. */
export function notOnLocalHint(config: Config): string | null {
  const names = enabledHosts(config).map((h) => h.name);
  return names.length > 0 ? hostMsg.idNotOnLocal(names) : null;
}
