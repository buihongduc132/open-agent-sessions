import type { QuotaCap } from "../stats/types";

export type AgentKind = "opencode" | "codex" | "claude" | "hermes" | "gemini" | "antigravity" | "pi" | "zcode" | "grok";

export type OpenCodeStorageMode = "auto" | "db" | "jsonl";

export interface OpenCodeStorageConfig {
  mode: OpenCodeStorageMode;
  db_path?: string;
  jsonl_path?: string;
}

export interface BaseAgentEntry {
  agent: AgentKind;
  alias: string;
  enabled: boolean;
}

export interface OpenCodeAgentEntry extends BaseAgentEntry {
  agent: "opencode";
  storage: OpenCodeStorageConfig;
  [key: string]: unknown;
}

export interface OtherAgentEntry extends BaseAgentEntry {
  agent: "codex" | "claude" | "hermes" | "gemini" | "antigravity" | "pi" | "zcode" | "grok";
  [key: string]: unknown;
}

export type AgentEntry = OpenCodeAgentEntry | OtherAgentEntry;

/** Remote machine queried over ssh (oas-multi-machine T1). */
export interface HostEntry {
  /** Display name, tagged on rows as `host`. Unique; not "local"; not Config.host_name. */
  name: string;
  /** ssh destination (alias or user@host). Non-empty. */
  ssh: string;
  /** Absolute path of the remote oas binary. Required, non-empty [G2]. */
  oas: string;
  /** Default true. */
  enabled: boolean;
  /** Per-host timeout in seconds. Default DEFAULT_HOST_TIMEOUT_S (src/config/hosts.ts). */
  timeout_s: number;
}

export interface Config {
  agents: AgentEntry[];
  /** True when the file had no `agents:` key and `agents` holds the built-in defaults. */
  agentsDefaulted?: boolean;
  /** oas-dashboard: quota caps (validated by validateQuotaCaps). */
  quota?: QuotaCap[];
  /** Other machines to pull from. Undefined when key absent or empty. */
  hosts?: HostEntry[];
  /** Name of THIS machine in stats rows; default os.hostname() short. */
  host_name?: string;
}

export interface OpenCodeStorageDefaults {
  dbPath: string;
  jsonlPath: string;
}

export interface ResolvedOpenCodeStorage {
  mode: "db" | "jsonl";
  path: string;
  dbPath: string;
  jsonlPath: string;
}
