import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../config/types";

function realStore(path: string, onNetwork?: OnNetwork): string | null {
  try {
    return onNetwork?.(path) ?? realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * `oas skills` guard (plan A4): the resolved path when it is on a network disk, which must then not be stat-ed or
 * listed; such a dir is returned as a store unchecked.
 */
export type OnNetwork = (path: string) => string | null;

/**
 * Every `<home>/.claude*\/projects` dir as a claude entry to APPEND (alias = dir suffix, `.claude` -> "main"),
 * one per real path, skipping real paths already configured.
 */
export function discoverClaudeStores(
  home: string,
  config: Config,
  onNetwork?: OnNetwork,
): { agent: "claude"; alias: string; enabled: true; path: string }[] {
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "claude") continue;
    const path = (a as { path?: string }).path;
    const root = path?.startsWith("~/") ? join(home, path.slice(2)) : path ?? join(home, ".claude", "projects");
    const r = realStore(root, onNetwork);
    if (r) seen.add(r);
  }
  let dirs: string[] = [];
  try {
    if (onNetwork?.(home)) return [];
    dirs = readdirSync(home).filter((d) => d === ".claude" || d.startsWith(".claude-")).sort();
  } catch {
    return [];
  }
  const out: { agent: "claude"; alias: string; enabled: true; path: string }[] = [];
  for (const d of dirs) {
    const path = join(home, d, "projects");
    const net = onNetwork?.(path);
    if (!net && !existsSync(path)) continue;
    const r = net || realStore(path, onNetwork);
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
  onNetwork?: OnNetwork,
): { agent: "antigravity"; alias: string; enabled: true; path: string }[] {
  const gemini = join(home, ".gemini");
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "antigravity") continue;
    const path = typeof a.path === "string" ? a.path : join(gemini, "antigravity");
    const root = path.startsWith("~/") ? join(home, path.slice(2)) : path;
    const r = onNetwork?.(join(root, "brain")) ?? realStore(root, onNetwork);
    if (r) seen.add(r);
  }
  if (onNetwork?.(gemini)) return [{ agent: "antigravity", alias: "antigravity", enabled: true, path: gemini }];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(gemini).filter((d) => d.startsWith("antigravity")).sort();
  } catch {
    return [];
  }
  const out: { agent: "antigravity"; alias: string; enabled: true; path: string }[] = [];
  for (const d of dirs) {
    const path = join(gemini, d);
    const net = onNetwork?.(join(path, "brain"));
    if (!net && !existsSync(join(path, "brain"))) continue;
    const r = net || realStore(path, onNetwork);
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
  onNetwork?: OnNetwork,
): { agent: "hermes"; alias: string; enabled: true; path: string }[] {
  const root = join(home, ".hermes");
  const seen = new Set<string>();
  for (const a of config.agents) {
    if (a.agent !== "hermes") continue;
    const p = (a as { path?: string }).path;
    const r = realStore(p ? (p.startsWith("~/") ? join(home, p.slice(2)) : p) : join(root, "state.db"), onNetwork);
    if (r) seen.add(r);
  }
  const profiles = join(root, "profiles");
  if (onNetwork?.(profiles)) return [{ agent: "hermes", alias: "hermes-profiles", enabled: true, path: profiles }];
  let names: string[] = [];
  try {
    names = readdirSync(profiles).sort();
  } catch {
    return [];
  }
  const out: { agent: "hermes"; alias: string; enabled: true; path: string }[] = [];
  for (const n of names) {
    const path = join(profiles, n, "state.db");
    const net = onNetwork?.(path);
    if (!net && !existsSync(path)) continue;
    const r = net || realStore(path, onNetwork);
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push({ agent: "hermes", alias: `hermes-${n}`, enabled: true, path });
  }
  return out;
}
