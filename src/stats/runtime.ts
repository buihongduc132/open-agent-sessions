/**
 * Config + adapter registry for the stats CLI and the dashboard server.
 */
import { existsSync } from "node:fs";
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

/** Same search order as `bin/oas`; throws on an unreadable config instead of exiting. */
export function loadStatsRuntime(cwd: string = process.cwd()): StatsRuntime {
  const paths = [
    join(cwd, "oas.config.yaml"),
    join(cwd, "oas.config.yml"),
    join(homedir(), ".config", "oas", "config.yaml"),
    join(homedir(), ".config", "oas", "config.yml"),
  ];
  let config: Config = { agents: [{ agent: "opencode", alias: "default", enabled: true, storage: { mode: "auto" } }] as Config["agents"] };
  for (const path of paths) {
    if (!existsSync(path)) continue;
    try {
      config = loadConfigFromFile(path);
    } catch (error) {
      throw new Error(`Failed to load config from ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    break;
  }
  config = withDefaultClaude(config);
  return { config, registry: createAdapterRegistry(config, createAllAgentFactories(cwd)) };
}

/**
 * Claude sessions are the bulk of the usage data but a claude entry makes every `oas search`/`list`
 * parse thousands of files, so the repo config omits it. Stats add `claude:main` when none is set.
 */
export function withDefaultClaude(config: Config): Config {
  if (config.agents.some((a) => a.agent === "claude")) return config;
  const projects = join(homedir(), ".claude", "projects");
  if (!existsSync(projects)) return config;
  const entry = { agent: "claude", alias: "main", enabled: true, path: projects } as Config["agents"][number];
  return { ...config, agents: [...config.agents, entry] };
}
