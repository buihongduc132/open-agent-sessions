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
import type { UseLedger } from "./ledger";
import { NOT_READ, networkTarget, type MountIo } from "./mounts";
import { claudeHistory, readClaude } from "./readers-claude";
import { readHermes, readOpencode, readZcode } from "./readers-db";
import { readAntigravity, readCodex, readGrok, readPi, type ReadResult, type StoreReader } from "./readers-jsonl";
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

/** `network` = on a network disk: listed, never opened. */
export type FoundStore = StoreRef & { network: boolean };

/**
 * Every store of this home, one per real path; a missing one is not listed. The mount table is asked before any
 * file call on a store path (A4.4).
 */
export function discoverStores(home: string, io?: MountIo): FoundStore[] {
  const net = (path: string) => networkTarget(path, io);
  const none = { agents: [] } as unknown as Config;
  const found = [...discoverClaudeStores(home, none, net), ...discoverAntigravityStores(home, none, net)].map((s) => ({
    agent: s.agent,
    alias: s.alias,
    root: s.path,
  }));
  const fixed = (agent: string, root: string): StoreRef => ({ agent, alias: "main", root });
  const all: StoreRef[] = [
    ...found,
    ...codexStores(home),
    fixed("hermes", join(home, ".hermes", "state.db")),
    ...discoverHermesStores(home, none, net).map((s) => ({ agent: s.agent, alias: s.alias, root: s.path })),
    fixed("zcode", defaultZcodeDbPath(home)),
    fixed("pi", defaultPiSessionsDir(home, net)),
    fixed("grok", defaultGrokSessionsDir(undefined, home)),
    fixed("opencode", getOpenCodeDefaults(home).dbPath),
  ];
  const seen = new Set<string>();
  return all.flatMap((s) => {
    // what a reader lists; for agy that is `brain/`, which can be a link of its own
    const target = net(s.agent === "antigravity" ? join(s.root, "brain") : s.root);
    if (target === null && !existsSync(s.root)) return [];
    const path = target ?? real(s.root);
    if (!path || seen.has(path)) return [];
    seen.add(path);
    return [{ ...s, network: target !== null }];
  });
}

/** One store into the ledger; a store on a network disk is only reported. */
export function readStore(store: FoundStore, since: string, ledger: UseLedger, io?: MountIo): ReadResult {
  if (!store.network) return READERS[store.agent](store, since, ledger, io);
  let typedOldest: string | null = null;
  try {
    // claude's prompt history is a file of its own, which may be local
    if (store.agent === "claude") typedOldest = claudeHistory(store, ledger, io);
  } catch {
    // the store is reported as not read
  }
  return { oldest: null, typedOldest, failed: NOT_READ };
}
