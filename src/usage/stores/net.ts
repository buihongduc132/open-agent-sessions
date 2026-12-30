import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defaultGrokSessionsDir } from "../../adapters/grok";
import { getOpenCodeDefaults } from "../../adapters/opencode";
import { defaultPiSessionsDir } from "../../adapters/pi";
import { createZcodeAdapter, defaultZcodeDbPath } from "../../adapters/zcode";
import type { AgentEntry, Config } from "../../config/types";
import { createAllAgentFactories } from "../../core/agent-factories";
import { createAdapterRegistry } from "../../core/registry";
import { networkTarget, type MountIo } from "../../shared/mounts";
import type { OnNetwork } from "./discover";

export interface SkippedStore {
  agent: string;
  alias: string;
  netPath: string;
}

const expand = (path: string, home: string) => path.startsWith("~/") ? join(home, path.slice(2)) : path;

export function storePathOf(entry: AgentEntry, home: string, onNetwork: OnNetwork): string | null {
  if (typeof entry.path === "string" && entry.path.trim()) return expand(entry.path, home);
  switch (entry.agent) {
    case "pi": return defaultPiSessionsDir(home, onNetwork);
    case "grok": return defaultGrokSessionsDir(undefined, home);
    case "zcode": return defaultZcodeDbPath(home);
    case "codex": return join(home, ".codex", "sessions");
    case "gemini": return join(home, ".gemini", "tmp");
    case "antigravity": return join(home, ".gemini", "antigravity");
    case "hermes": return join(home, ".hermes", "state.db");
    case "claude":
      for (const dir of ["projects", "transcripts"]) {
        const path = join(home, ".claude", dir);
        if (onNetwork(path) || statSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
      }
      return join(home, ".claude", "sessions");
    case "opencode": {
      const defaults = getOpenCodeDefaults(home);
      const db = expand(entry.storage.db_path ?? defaults.dbPath, home);
      const jsonl = expand(entry.storage.jsonl_path ?? defaults.jsonlPath, home);
      if (entry.storage.mode === "jsonl") return jsonl;
      if (entry.storage.mode === "db" || onNetwork(db) || existsSync(db)) return db;
      return onNetwork(jsonl) || existsSync(jsonl) ? jsonl : db;
    }
  }
}

export function networkStore(agent: string, path: string, net: OnNetwork): string | null {
  const root = net(path);
  if (root || agent !== "antigravity") return root;
  const brain = net(join(path, "brain"));
  return brain && basename(brain) === "brain" ? dirname(brain) : brain;
}

export function splitNetworkStores(config: Config, home: string, io?: MountIo): { config: Config; skipped: SkippedStore[] } {
  const net = (p: string) => networkTarget(p, io);
  const skipped: SkippedStore[] = [];
  const agents: AgentEntry[] = [];
  for (const entry of config.agents) {
    const path = entry.enabled && storePathOf(entry, home, net);
    if (!path) {
      agents.push(entry);
      continue;
    }
    const netPath = networkStore(entry.agent, path, net);
    if (netPath) skipped.push({ agent: entry.agent, alias: entry.alias, netPath });
    else if (entry.agent === "opencode") {
      // The adapter probes both paths even in explicit mode. Pin both to the checked store.
      const jsonl = entry.storage.mode === "jsonl" || (entry.storage.mode === "auto" &&
        path === expand(entry.storage.jsonl_path ?? getOpenCodeDefaults(home).jsonlPath, home));
      agents.push({ ...entry, storage: { mode: jsonl ? "jsonl" : "db", db_path: path, jsonl_path: path } });
    } else agents.push({ ...entry, path });
  }
  return { config: { ...config, agents }, skipped };
}

export function usageRegistry(config: Config, cwd: string) {
  return createAdapterRegistry(config, {
    ...createAllAgentFactories(cwd),
    zcode: (entry) => createZcodeAdapter({ ...entry, agent: "zcode" }, {
      dbPath: typeof entry.path === "string" ? entry.path : undefined,
    }),
  });
}
