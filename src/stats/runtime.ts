import { networkTarget, type MountIo } from "../shared/mounts";
/**
 * Config + adapter registry for the stats CLI and the dashboard server.
 */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfigFromFile, type Config } from "../config";
import { createAllAgentFactories } from "../core/agent-factories";
import { createAdapterRegistry } from "../core/registry";
import type { AdapterRegistry } from "../core/types";

export interface StatsRuntime {
  config: Config;
  registry: AdapterRegistry;
}

/**
 * Same search order as `bin/oas`; throws on an unreadable config instead of exiting.
 * A cwd config without `hosts:` takes `hosts`/`host_name` from the home config: the managed
 * `# oas-hosts` block (ops/deploy/oas-hosts-config.sh) stays the one source of the hosts list,
 * while the cwd config keeps owning agents (the dashboard runs with cwd = repo).
 */
export function loadStatsRuntime(cwd: string = process.cwd(), home: string = homedir()): StatsRuntime {
  const config = loadStatsConfig(cwd, home);
  return { config, registry: createAdapterRegistry(config, createAllAgentFactories(cwd)) };
}

/** Config half of loadStatsRuntime (no adapters opened). */
export function loadStatsConfig(cwd: string = process.cwd(), home: string = homedir(), io?: MountIo): Config {
  const cwdPaths = [join(cwd, "oas.config.yaml"), join(cwd, "oas.config.yml")];
  const homePaths = [join(home, ".config", "oas", "config.yaml"), join(home, ".config", "oas", "config.yml")];
  const cwdPath = cwdPaths.find((p) => !networkTarget(p, io) && existsSync(p));
  const homePath = homePaths.find((p) => !networkTarget(p, io) && existsSync(p));
  let config: Config = { agents: [{ agent: "opencode", alias: "default", enabled: true, storage: { mode: "auto" } }] as Config["agents"] };
  const path = cwdPath ?? homePath;
  if (path) config = loadOrThrow(path);
  if (cwdPath && homePath && config.hosts === undefined) {
    const homeConfig = loadOrThrow(homePath);
    if (homeConfig.hosts !== undefined) {
      config = { ...config, hosts: homeConfig.hosts, host_name: config.host_name ?? homeConfig.host_name };
    }
  }
  return withDefaultClaude(config, home, io);
}

function loadOrThrow(path: string): Config {
  try {
    return loadConfigFromFile(path);
  } catch (error) {
    throw new Error(`Failed to load config from ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Default Claude stores (plan T7, D11): alias -> config dir under the home dir. */
const DEFAULT_CLAUDE_STORES: ReadonlyArray<readonly [string, string]> = [
  ["main", ".claude"],
  ["clipwx", ".claude-clipwx"],
];

/**
 * Claude sessions are the bulk of the usage data but a claude entry makes every `oas search`/`list`
 * parse thousands of files, so the repo config omits it. Stats add `claude:main` and `claude:clipwx`
 * (when their projects dir exists; same real path counted once) unless the config already has a claude entry.
 */
export function withDefaultClaude(config: Config, home: string = homedir(), io?: MountIo): Config {
  if (config.agents.some((a) => a.agent === "claude")) return config;
  // clipwx/projects may be a symlink to main's projects: count each real store once.
  const seen = new Set<string>();
  const added = DEFAULT_CLAUDE_STORES.map(([alias, dir]) => ({ alias, path: join(home, dir, "projects") }))
    .filter((s) => {
      const net = networkTarget(s.path, io);
      if (!net && !existsSync(s.path)) return false;
      const real = net ?? realpathSync(s.path);
      if (seen.has(real)) return false;
      seen.add(real);
      return true;
    })
    .map((s) => ({ agent: "claude", alias: s.alias, enabled: true, path: s.path }) as Config["agents"][number]);
  return added.length ? { ...config, agents: [...config.agents, ...added] } : config;
}
