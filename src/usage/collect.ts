/**
 * Local + fleet collection for `oas usage` (plan R6c, R10). Remote hosts run
 * `<oas> usage --local-only --format events --since X --until Y` over the shared ssh runner.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Config, HostEntry } from "../config/types";
import { createAllAgentFactories } from "../core/agent-factories";
import { LOCAL_ONLY_FLAG, NO_HOSTS_ENV } from "../core/hosts";
import { createAdapterRegistry } from "../core/registry";
import type { AdapterRegistry } from "../core/types";
import { resolveHostName } from "../stats/collect";
import { defaultRunRemote, type RemoteStatsRun } from "../stats/hosts";
import { loadStatsConfig, type StatsRuntime } from "../stats/runtime";
import { defaultStateDir, readLedgerLinks } from "./attribute";
import { statsRowsToUsage, type ExtractResult } from "./extract";
import { defaultQuotaPath, readQuotaSnapshot } from "./quota";
import type { SourceTotal, UsageEvent, UsagePayload } from "./types";

export interface LocalUsageOpts {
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
  const events: UsageEvent[] = [];
  const sources: SourceTotal[] = [];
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
  const { links, files } = readLedgerLinks(opts.stateDir ?? defaultStateDir());
  const quota = readQuotaSnapshot(opts.quotaPath ?? defaultQuotaPath(), host);
  return { host, window, events, links, ledgerFiles: files, quota, sources, requestSessions: [...requestSessions] };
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
  const payloads = [collectLocalUsage(registry, resolveHostName(config), window, opts)];
  const offline: { name: string; error: string }[] = [];
  const remotes = (config.hosts ?? []).filter((h) => h.enabled);
  if (process.env[NO_HOSTS_ENV] || remotes.length === 0) return { payloads, offline };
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
  return { payloads, offline };
}

/**
 * Every `<home>/.claude*\/projects` dir as a claude entry to APPEND (alias = dir suffix, `.claude` -> "main"),
 * one per real path, skipping real paths already configured.
 */
export function discoverClaudeStores(
  home: string,
  config: Config,
): { agent: "claude"; alias: string; enabled: true; path: string }[] {
  const real = (p: string): string | null => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "claude") continue;
    const path = (a as { path?: string }).path;
    const r = path ? real(path) : null;
    if (r) seen.add(r);
  }
  let dirs: string[] = [];
  try {
    dirs = readdirSync(home).filter((d) => d === ".claude" || d.startsWith(".claude-")).sort();
  } catch {
    return [];
  }
  const out: { agent: "claude"; alias: string; enabled: true; path: string }[] = [];
  for (const d of dirs) {
    const path = join(home, d, "projects");
    if (!existsSync(path)) continue;
    const r = real(path);
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push({ agent: "claude", alias: d === ".claude" ? "main" : d.slice(".claude-".length), enabled: true, path });
  }
  return out;
}

/**
 * Every `<home>/.gemini/antigravity*` dir holding `brain/` as an antigravity entry to APPEND (alias = dir name),
 * one per real path, skipping real paths already configured (a configured entry without `path` = `.gemini/antigravity`).
 */
export function discoverAntigravityStores(
  home: string,
  config: Config,
): { agent: "antigravity"; alias: string; enabled: true; path: string }[] {
  const real = (p: string): string | null => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const gemini = join(home, ".gemini");
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "antigravity") continue;
    const r = real((a as { path?: string }).path ?? join(gemini, "antigravity"));
    if (r) seen.add(r);
  }
  let dirs: string[] = [];
  try {
    dirs = readdirSync(gemini).filter((d) => d.startsWith("antigravity")).sort();
  } catch {
    return [];
  }
  const out: { agent: "antigravity"; alias: string; enabled: true; path: string }[] = [];
  for (const d of dirs) {
    const path = join(gemini, d);
    if (!existsSync(join(path, "brain"))) continue;
    const r = real(path);
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push({ agent: "antigravity", alias: d, enabled: true, path });
  }
  return out;
}

/**
 * Every `<home>/.hermes/profiles/<name>/state.db` as a hermes entry to APPEND (alias `hermes-<name>`, sorted),
 * one per real path, skipping real paths already configured (a configured hermes entry without `path` = `<home>/.hermes/state.db`).
 */
export function discoverHermesStores(
  home: string,
  config: Config,
): { agent: "hermes"; alias: string; enabled: true; path: string }[] {
  const real = (p: string): string | null => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const root = join(home, ".hermes");
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "hermes") continue;
    const p = (a as { path?: string }).path;
    const r = real(p ? (p.startsWith("~/") ? join(home, p.slice(2)) : p) : join(root, "state.db"));
    if (r) seen.add(r);
  }
  let names: string[] = [];
  try {
    names = readdirSync(join(root, "profiles")).sort();
  } catch {
    return [];
  }
  const out: { agent: "hermes"; alias: string; enabled: true; path: string }[] = [];
  for (const n of names) {
    const path = join(root, "profiles", n, "state.db");
    if (!existsSync(path)) continue;
    const r = real(path);
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push({ agent: "hermes", alias: `hermes-${n}`, enabled: true, path });
  }
  return out;
}

/** Stats runtime plus every discovered claude store (aliases made unique against configured ones). */
export function loadUsageRuntime(
  cwd: string = process.cwd(),
  home: string = process.env.HOME || homedir(),
  bundled: string = join(import.meta.dir, "..", "..", "oas.config.yaml"),
): StatsRuntime {
  // No cwd / home config (fresh `~/.oas` install on a peer): use the repo's own agent list, so a peer reports
  // every installed agent instead of only the built-in opencode default. A missing store then shows as a failed source.
  const searched = [join(cwd, "oas.config.yaml"), join(cwd, "oas.config.yml"), join(home, ".config", "oas", "config.yaml"), join(home, ".config", "oas", "config.yml")];
  const noConfig = !searched.some((p) => existsSync(p)) && existsSync(bundled);
  const base = loadStatsConfig(noConfig ? dirname(bundled) : cwd, home);
  const taken = new Set(base.agents.filter((a) => a.agent === "claude").map((a) => a.alias));
  const extra: Config["agents"] = discoverClaudeStores(home, base).map((e) => {
    let alias = e.alias;
    while (taken.has(alias)) alias = `${alias}-store`;
    taken.add(alias);
    return { ...e, alias };
  });
  const takenAgy = new Set(base.agents.filter((a) => a.agent === "antigravity").map((a) => a.alias));
  for (const e of discoverAntigravityStores(home, base)) {
    let alias = e.alias;
    while (takenAgy.has(alias)) alias = `${alias}-store`;
    takenAgy.add(alias);
    extra.push({ ...e, alias });
  }
  const takenHermes = new Set(base.agents.filter((a) => a.agent === "hermes").map((a) => a.alias));
  for (const e of discoverHermesStores(home, base)) {
    let alias = e.alias;
    while (takenHermes.has(alias)) alias = `${alias}-store`;
    takenHermes.add(alias);
    extra.push({ ...e, alias });
  }
  const config = { ...base, agents: [...base.agents, ...extra] } as Config;
  return { config, registry: createAdapterRegistry(config, createAllAgentFactories(cwd)) };
}
