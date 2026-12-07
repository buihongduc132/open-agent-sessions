/**
 * Adapter factories for every supported agent kind. Shared by `bin/oas` and the stats runtime.
 */
import type { AgentEntry } from "../config/types";
import {
  createOpenCodeAdapter,
  createCodexAdapter,
  createClaudeAdapter,
  createHermesAdapter,
  createGeminiAdapter,
  createAntigravityAdapter,
  createPiAdapter,
  createZcodeAdapter,
  createGrokAdapter,
} from "../adapters";

/** Codex/claude adapters use the `path` field from config, if present. */
export function createAllAgentFactories(cwd: string) {
  return {
    opencode: (entry: AgentEntry) => createOpenCodeAdapter(entry as any, { cwd }),
    codex: (entry: AgentEntry) => createCodexAdapter(entry as any, { defaultPath: (entry as any).path }),
    claude: (entry: AgentEntry) => createClaudeAdapter(entry as any, {}),
    hermes: (entry: AgentEntry) => createHermesAdapter(entry as any),
    gemini: (entry: AgentEntry) => createGeminiAdapter(entry as any),
    antigravity: (entry: AgentEntry) => createAntigravityAdapter(entry as any),
    pi: (entry: AgentEntry) => createPiAdapter(entry as any, {}),
    zcode: (entry: AgentEntry) => createZcodeAdapter(entry as any),
    grok: (entry: AgentEntry) => createGrokAdapter(entry as any),
  };
}
