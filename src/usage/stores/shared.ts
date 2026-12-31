import { peerPathGuard } from "./roots";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { AgentEntry, AgentKind, Config } from "../../config/types";
import { isAgentKind } from "../../core/constants";
import { networkTarget, type MountIo } from "../../shared/mounts";
import { projectOf } from "../../stats/project";
import type { SourceTotal, UsagePayload } from "../types";
import { networkStore, storePathOf } from "./net";

function localPath(agent: AgentKind, path: string, io?: MountIo): string | null {
  if (!isAbsolute(path) || path.includes("\0") || path.split("/").includes("..")) return null;
  try {
    if (networkStore(agent, path, (p) => networkTarget(p, io))) return null;
    const real = realpathSync(path);
    const stat = statSync(real);
    if (real === "/" || (!stat.isFile() && !stat.isDirectory())) return null;
    accessSync(real, constants.R_OK | (stat.isDirectory() ? constants.X_OK : 0));
    return real;
  } catch {
    return null;
  }
}

function sharedEntry(agent: AgentKind, alias: string, path: string): AgentEntry {
  if (agent === "opencode") {
    return { agent, alias, enabled: true, storage: {
      mode: path.endsWith(".jsonl") ? "jsonl" : "db", db_path: path, jsonl_path: path,
    } };
  }
  return { agent, alias, enabled: true, path };
}

/** Reuse owner reads and coalesce peer references before opening any additional store. */
export function adoptSharedStores(
  payloads: UsagePayload[],
  read: (agents: Config["agents"]) => UsagePayload,
  io?: MountIo,
  configured: Config["agents"] = [],
  roots?: string[],
): UsagePayload[] {
  const [owner, ...peers] = payloads;
  if (!peers.length) return payloads;
  const trusted = peerPathGuard(roots, io);
  const known = new Map<string, string>();
  const outcomes = new Map(owner.sources.map((s) => [s.source, s.failed]));
  const pending: AgentEntry[] = [];
  const claims = new Map<SourceTotal, string>();
  const aliases = new Set(configured.map((e) => e.alias));
  for (const entry of configured) {
    const source = `${entry.agent}:${entry.alias}`;
    if (!entry.enabled || !outcomes.has(source)) continue;
    const path = storePathOf(entry, process.env.HOME || homedir(), (p) => networkTarget(p, io));
    const real = path && localPath(entry.agent, path, io);
    if (real) known.set(`${entry.agent}:${real}`, source);
  }
  let index = 0;
  for (const peer of peers) {
    for (const event of peer.events) {
      const cwd = event.netCwd;
      if (typeof cwd !== "string") continue;
      delete event.netCwd;
      if (!isAbsolute(cwd) || !trusted(cwd)) continue;
      const ownerProject = projectOf(cwd, { io });
      event.project = ownerProject.project;
      event.projectId = ownerProject.projectId;
    }
    for (const source of peer.sources) {
      if (typeof source.netPath !== "string" || typeof source.source !== "string") continue;
      const agent = source.source.split(":")[0];
      if (!isAgentKind(agent) || !trusted(source.netPath)) continue;
      const real = localPath(agent, source.netPath, io);
      if (!real) continue;
      const key = `${agent}:${real}`;
      let name = known.get(key);
      if (!name) {
        let alias: string;
        do { alias = `shared-${agent}-${++index}`; } while (aliases.has(alias));
        pending.push(sharedEntry(agent, alias, real));
        name = `${agent}:${alias}`;
        known.set(key, name);
      }
      claims.set(source, name);
    }
  }
  if (pending.length) {
    const extra = read(pending);
    for (const event of extra.events) owner.events.push(event);
    for (const source of extra.sources) {
      owner.sources.push(source);
      outcomes.set(source.source, source.failed);
    }
    owner.requestSessions = [...new Set([...owner.requestSessions, ...extra.requestSessions])];
  }
  for (const [source, name] of claims) {
    if (outcomes.get(name) === null) source.failed = null;
  }
  return payloads;
}
