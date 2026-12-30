/**
 * Local + fleet collection for `oas usage` (plan R6c, R10). Remote hosts run
 * `<oas> usage --local-only --format events --since X --until Y` over the shared ssh runner.
 */
import { existsSync } from "node:fs";
import { adoptSharedStores, discoverClaudeStores, discoverAntigravityStores, discoverHermesStores } from "./stores";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Config, HostEntry } from "../config/types";
import { networkTarget, NOT_READ, withMountIo, type MountIo } from "../shared/mounts";
import { LOCAL_ONLY_FLAG, NO_HOSTS_ENV } from "../core/hosts";
import { loadProjectMemory, saveProjectMemory } from "../stats/project/memory";
import { splitNetworkStores, usageRegistry, type SkippedStore } from "./stores/net";
import type { AdapterRegistry } from "../core/types";
import { resolveHostName } from "../stats/collect";
import { defaultRunRemote, type RemoteStatsRun } from "../stats/hosts";
import { loadStatsConfig, type StatsRuntime } from "../stats/runtime";
import { defaultStateDir, readLedgerLinks } from "./attribute";
import { statsRowsToUsage, type ExtractResult } from "./extract";
import { defaultQuotaPath, readQuotaSnapshot } from "./quota";
import type { SourceTotal, UsageEvent, UsagePayload } from "./types";

export interface LocalUsageOpts {
  skipped?: SkippedStore[];
  io?: MountIo;
  memoryPath?: string;
  stateDir?: string;
  quotaPath?: string;
}

export interface FleetUsageOpts extends LocalUsageOpts {
  runRemote?: (host: HostEntry, args: string[]) => Promise<RemoteStatsRun>;
}

const zero = () => ({ events: 0, tokens: 0, measuredUsd: 0 });
/** Version string of createBrokenAdapter (src/adapters/broken.ts). */
const BROKEN_VERSION = "0.0.0-broken";

/** One payload for this machine: every adapter's usage (getUsage, else stats fallback), ledger links, quota snapshot. */
export function collectLocalUsage(
  registry: AdapterRegistry,
  host: string,
  window: { since: string; until: string },
  opts: LocalUsageOpts = {},
): UsagePayload {
  return withMountIo(opts.io, () => {
    if (opts.memoryPath) loadProjectMemory(opts.memoryPath);
    const payload = readUsage(registry, host, window, opts);
    if (opts.memoryPath) saveProjectMemory(opts.memoryPath);
    return payload;
  });
}

function readUsage(registry: AdapterRegistry, host: string, window: UsagePayload["window"], opts?: LocalUsageOpts): UsagePayload {
  const events: UsageEvent[] = [];
  const sources: SourceTotal[] = (opts?.skipped ?? []).map(({ agent, alias, netPath }) => ({
    host, source: `${agent}:${alias}`, failed: NOT_READ, netPath,
    raw: zero(), superseded: zero(), outOfWindow: zero(), undated: zero(), shipped: zero(),
  }));
  const requestSessions = new Set<string>();
  for (const adapter of registry.adapters) {
    const ctx = { host, agent: adapter.agent, alias: adapter.alias, window };
    let result: ExtractResult | null = null;
    try {
      if (adapter.getUsage) result = adapter.getUsage(window) as ExtractResult;
      else if (adapter.getSessionStats) result = statsRowsToUsage(adapter.getSessionStats(), ctx);
      else if (adapter.version === BROKEN_VERSION && adapter.listSessionsByTimeRange) {
        adapter.listSessionsByTimeRange({});
        throw new Error(`no usage reader for ${adapter.agent} (adapter failed to load)`);
      } else throw new Error(`no usage reader for ${adapter.agent}`);
    } catch (error) {
      const message = (error as Error).message.split("\n")[0];
      process.stderr.write(`oas usage: ${adapter.agent}:${adapter.alias}: ${message}\n`);
      sources.push({
        host,
        source: `${adapter.agent}:${adapter.alias}`,
        raw: zero(),
        superseded: zero(),
        outOfWindow: zero(),
        undated: zero(),
        shipped: zero(),
        failed: message,
      });
      continue;
    }
    for (const ev of result.events) events.push({ ...ev, host });
    sources.push({ ...result.source, host });
    for (const k of result.requestSessions) requestSessions.add(k);
  }
  const rows = { host, window, events, sources, requestSessions: [...requestSessions] };
  if (!opts) return { ...rows, links: [], ledgerFiles: 0, quota: null };
  const state = opts.stateDir ?? defaultStateDir();
  const snapshot = opts.quotaPath ?? defaultQuotaPath();
  const { links, files } = networkTarget(state) ? { links: [], files: 0 } : readLedgerLinks(state);
  const quota = networkTarget(snapshot) ? null : readQuotaSnapshot(snapshot, host);
  return { ...rows, links, ledgerFiles: files, quota };
}

function isPayload(v: unknown): v is UsagePayload {
  const p = v as UsagePayload;
  return !!p && typeof p === "object" && Array.isArray(p.events) && Array.isArray(p.sources) && Array.isArray(p.links);
}

/** Restamp every row with the configured host name (the remote may call itself something else). */
function restamp(p: UsagePayload, name: string): UsagePayload {
  return {
    ...p,
    host: name,
    events: p.events.map((e) => ({ ...e, host: name })),
    sources: p.sources.map((s) => ({ ...s, host: name })),
    quota: p.quota ? { ...p.quota, host: name, windows: p.quota.windows.map((w) => ({ ...w, host: name })) } : null,
    requestSessions: p.requestSessions ?? [],
  };
}

/** Local payload first, then every enabled remote in config order; a failing host -> `offline`, run continues. */
export async function collectFleetUsage(
  config: Config,
  registry: AdapterRegistry,
  window: { since: string; until: string },
  opts: FleetUsageOpts = {},
): Promise<{ payloads: UsagePayload[]; offline: { name: string; error: string }[] }> {
  const host = resolveHostName(config);
  const payloads = [withMountIo(opts.io, () => {
    if (opts.memoryPath) loadProjectMemory(opts.memoryPath);
    return readUsage(registry, host, window, opts);
  })];
  const offline: { name: string; error: string }[] = [];
  const remotes = process.env[NO_HOSTS_ENV] ? [] : (config.hosts ?? []).filter((h) => h.enabled);
  const run = opts.runRemote ?? defaultRunRemote;
  const args = ["usage", LOCAL_ONLY_FLAG, "--format", "events", "--since", window.since, "--until", window.until];
  const results = await Promise.all(
    remotes.map(async (h): Promise<UsagePayload | { error: string }> => {
      try {
        const res = await run(h, args);
        if (res.exitCode !== 0) return { error: (res.stderr.trim().split("\n")[0] || `exit ${res.exitCode}`).slice(0, 200) };
        const parsed = JSON.parse(res.stdout);
        return isPayload(parsed) ? restamp(parsed, h.name) : { error: "remote oas returned a non-usage payload" };
      } catch (e) {
        return { error: e instanceof SyntaxError ? "remote oas returned non-JSON output" : (e as Error).message };
      }
    }),
  );
  remotes.forEach((h, i) => {
    const r = results[i];
    if ("error" in r) {
      process.stderr.write(`oas usage: host ${h.name}: ${r.error}\n`);
      offline.push({ name: h.name, error: r.error });
    } else payloads.push(r);
  });
  withMountIo(opts.io, () => {
    adoptSharedStores(payloads, (agents) => readUsage(usageRegistry({ agents }, process.cwd()), host, window), opts.io, config.agents);
    if (opts.memoryPath) saveProjectMemory(opts.memoryPath);
  });
  return { payloads, offline };
}

export { discoverClaudeStores, discoverAntigravityStores, discoverHermesStores, type OnNetwork } from "./stores";

/** Stats runtime plus every discovered claude store (aliases made unique against configured ones). */
export function loadUsageRuntime(
  cwd: string = process.cwd(),
  home: string = process.env.HOME || homedir(),
  bundled: string = join(import.meta.dir, "..", "..", "oas.config.yaml"),
  io?: MountIo,
): StatsRuntime & { skipped: SkippedStore[] } {
  const net = (path: string) => networkTarget(path, io);
  // No cwd / home config (fresh `~/.oas` install on a peer): use the repo's own agent list, so a peer reports
  // every installed agent instead of only the built-in opencode default. A missing store then shows as a failed source.
  const searched = [join(cwd, "oas.config.yaml"), join(cwd, "oas.config.yml"), join(home, ".config", "oas", "config.yaml"), join(home, ".config", "oas", "config.yml")];
  const noConfig = !searched.some((p) => !net(p) && existsSync(p)) && !net(bundled) && existsSync(bundled);
  const base = loadStatsConfig(noConfig ? dirname(bundled) : cwd, home, io);
  const taken = new Set(base.agents.map((a) => a.alias));
  const agents = [...base.agents];
  for (const discover of [discoverClaudeStores, discoverAntigravityStores, discoverHermesStores]) {
    for (const entry of discover(home, base, net)) {
      let alias = entry.alias;
      while (taken.has(alias)) alias += "-store";
      taken.add(alias);
      agents.push({ ...entry, alias });
    }
  }
  const { config, skipped } = splitNetworkStores({ ...base, agents }, home, io);
  return { config, skipped, registry: usageRegistry(config, cwd) };
}
