/**
 * oas-multi-machine T3/T4: CLI glue for multi-host list/search/read/detail.
 * Scaffold stubs; GREEN implements. bin/oas only calls these (testable without spawning).
 */
import type { Config, HostEntry } from "../config/types";

export interface MultiHostResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface HostSelection {
  /** Hosts to ssh into (enabled, filtered by --host). */
  hosts: HostEntry[];
  /** Include local rows (false only for `--host <remote>`). */
  includeLocal: boolean;
}

/** `--version` text: "<package.json version> <git short sha>" (sha "unknown" when no git). */
export function versionString(): string {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine versionString");
}

/**
 * True when multi-host applies: config.hosts has enabled entries AND !localOnly AND env OAS_NO_HOSTS unset.
 * C13: false => caller keeps today's code path untouched.
 */
export function multiHostActive(
  _config: Config,
  _opts: { localOnly: boolean; env?: Record<string, string | undefined> },
): boolean {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine multiHostActive");
}

/**
 * Resolve `--host <name|local|all>` (undefined = all). `local` => hosts [], includeLocal true.
 * Unknown name => throws Error(hostMsg.unknownHost(name, configuredNames)) [C12].
 */
export function selectHosts(_config: Config, _hostOpt: string | undefined): HostSelection {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine selectHosts");
}

/**
 * list/search fan-out. Local rows = spawn `process.execPath <bin/oas> <sub> <args> --local-only --format json`,
 * tagged host = config.host_name ?? os.hostname(); remote via pullHosts; mergeRows; render json (plain array)
 * or text (formatSessionRow with host tag). `args` carry user flags minus --host/--local-only;
 * --limit forwarded unchanged AND re-applied after merge [G4]. exitCode 0 even when hosts fail [G7].
 */
export async function runMultiHost(
  _sub: string[],
  _args: string[],
  _config: Config,
  _opts?: { host?: string; format?: "text" | "json"; limit?: number },
): Promise<MultiHostResult> {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine runMultiHost");
}

/**
 * read/detail passthrough for `--host <name>` (name != local): runRemote(host, ["session", sub], args)
 * and return its stdout/stderr/exitCode verbatim. Unknown host => exit 1 + hostMsg.unknownHost [C12].
 */
export async function runRemoteSession(
  _sub: "read" | "detail",
  _args: string[],
  _config: Config,
  _hostName: string,
): Promise<MultiHostResult> {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine runRemoteSession");
}

/** Hint appended when local read/detail misses and hosts are configured; null when none configured [C10]. */
export function notOnLocalHint(_config: Config): string | null {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine notOnLocalHint");
}
