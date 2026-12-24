/**
 * One reader per harness (family "harness store reader") and where their stores are.
 * A new harness = 1 reader function + 1 `READERS` line + 1 `discoverStores` line.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { defaultGrokSessionsDir } from "../adapters/grok";
import { getOpenCodeDefaults } from "../adapters/opencode";
import { defaultPiSessionsDir } from "../adapters/pi";
import { defaultZcodeDbPath } from "../adapters/zcode";
import type { Config } from "../config/types";
import { discoverAntigravityStores, discoverClaudeStores, discoverHermesStores } from "../usage/collect";
import { readClaude } from "./readers-claude";
import { readHermes, readOpencode, readZcode } from "./readers-db";
import { readAntigravity, readCodex, readGrok, readPi, type StoreReader } from "./readers-jsonl";
import type { StoreRef } from "./types";

export type { ReadResult, StoreReader } from "./readers-jsonl";

export const READERS: Record<string, StoreReader> = {
  antigravity: readAntigravity,
  claude: readClaude,
  codex: readCodex,
  grok: readGrok,
  hermes: readHermes,
  opencode: readOpencode,
  pi: readPi,
  zcode: readZcode,
};

const real = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** `<home>/.codex*\/sessions`, alias = dir suffix or "main". */
function codexStores(home: string): StoreRef[] {
  let dirs: string[] = [];
  try {
    dirs = readdirSync(home).filter((d) => d === ".codex" || d.startsWith(".codex-")).sort();
  } catch {
    return [];
  }
  return dirs.map((d) => ({ agent: "codex", alias: d === ".codex" ? "main" : d.slice(".codex-".length), root: join(home, d, "sessions") }));
}

/** Every store of this home, one per real path; a missing one is not listed. */
export function discoverStores(home: string): StoreRef[] {
  const none = { agents: [] } as unknown as Config;
  const found = [...discoverClaudeStores(home, none), ...discoverAntigravityStores(home, none)].map((s) => ({
    agent: s.agent,
    alias: s.alias,
    root: s.path,
  }));
  const fixed = (agent: string, root: string): StoreRef => ({ agent, alias: "main", root });
  const all: StoreRef[] = [
    ...found,
    ...codexStores(home),
    fixed("hermes", join(home, ".hermes", "state.db")),
    ...discoverHermesStores(home, none).map((s) => ({ agent: s.agent, alias: s.alias, root: s.path })),
    fixed("zcode", defaultZcodeDbPath(home)),
    fixed("pi", defaultPiSessionsDir(home)),
    fixed("grok", defaultGrokSessionsDir(undefined, home)),
    fixed("opencode", getOpenCodeDefaults(home).dbPath),
  ];
  const seen = new Set<string>();
  return all.filter((s) => {
    if (!existsSync(s.root)) return false;
    const path = real(s.root);
    if (!path || seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}
