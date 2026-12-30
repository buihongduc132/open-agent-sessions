import { isNetworkPath, NOT_READ } from "../shared/mounts";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createLabel } from "./label";
import { createBrokenAdapter } from "./broken";
import { OtherAgentEntry } from "../config/types";
import { adapterRowCache, statsWithCache } from "../stats/extract/common";
import { extractPiStats } from "../stats/extract/pi";
import { extractPiUsage } from "../usage/extract";
import { openPiDigests, type PiDigests } from "./pi-digest";
import {
  Adapter,
  ForkResult,
  SearchQuery,
  SessionDetail,
  SessionMessage,
  SessionPart,
  SessionReadOptions,
  SessionSummary,
  TimeRangeOptions,
  ToolSearchQuery,
} from "../core/types";
import { normalizeTimestamp } from "../core/normalize";
import { errorMessage } from "../core/utils";
import type { SimilarSessionResult } from "../similarity/search";
import {
  collectJsonlFiles,
  forEachJsonlLine,
  maxIso,
  minIso,
  resolvePath,
  safeStat,
  sortByIsoDesc,
} from "./fs-utils";

/** Upper bound on buffered message JSON bytes for unbounded detail reads (issue #80). */
const MAX_DETAIL_BYTES = 16 * 1024 * 1024;

export type PiAdapterOptions = {
  /** Base dir of the stats row cache (default ~/.cache/oas/stats). */
  statsCacheDir?: string;
  /** Base dir of the list digest cache (default $XDG_CACHE_HOME/oas or ~/.cache/oas). */
  listCacheDir?: string;
  defaultPath?: string;
  configDir?: string;
  homeDir?: string;
};

// Pi JSONL event types
type PiSessionEntry = {
  type: "session";
  version?: number;
  id?: string;
  timestamp?: string;
  cwd?: string;
};

type PiMessageEntry = {
  type: "message";
  id?: string;
  parentId?: string;
  timestamp?: string;
  message?: {
    role?: string;
    content?: PiContentPart[] | string;
    provider?: string;
    model?: string;
    usage?: { input: number; output: number; totalTokens: number };
    errorMessage?: string;
  };
};

/**
 * Pi content part shapes (mirrors SessionPart union). text/tool/reasoning
 * are first-class; anything else passes through verbatim.
 */
type PiContentPart =
  | { type: "text"; text?: string }
  | { type: "tool"; tool?: string; state?: Record<string, unknown> }
  | { type: "reasoning"; text?: string }
  | { type: string; [key: string]: unknown };

type PiRecord = {
  type: string;
  id?: string;
  parentId?: string;
  timestamp?: string;
  message?: {
    role?: string;
    content?: PiContentPart[] | string;
    provider?: string;
    model?: string;
    agent?: string;
    usage?: { input: number; output: number; totalTokens: number };
    errorMessage?: string;
  };
  [key: string]: unknown;
};

/**
 * Pi adapter factory.
 *
 * Construction errors deferred to query time (OT4) — see ./broken.ts.
 */
export function createPiAdapter(
  entry: OtherAgentEntry,
  options: PiAdapterOptions = {}
): Adapter {
  try {
    return buildPiAdapter(entry, options);
  } catch (error) {
    return createBrokenAdapter(createLabel(entry), error);
  }
}

function buildPiAdapter(
  entry: OtherAgentEntry,
  options: PiAdapterOptions = {}
): Adapter {
  if (entry.agent !== "pi") {
    throw new Error(`Pi adapter requires agent "pi", got "${entry.agent}"`);
  }

  return {
    version: "1.0.0",
    listSessions: () => {
      const label = createLabel(entry);
      try {
        const rootPath = resolvePiPath(entry, options);
        const sessionDirs = collectSessionDirs(rootPath);
        const digests = openPiDigests(entry.alias, options.listCacheDir);
        const sessions = sessionDirs.map((dirPath) => parsePiSession(dirPath, entry, digests));
        // Only reached after a complete walk: a failed or partial walk must not drop entries.
        digests.close({ complete: true });
        return sessions;
      } catch (error) {
        const message = errorMessage(error);
        if (message.includes(label)) {
          throw new Error(message);
        }
        throw new Error(`${label} ${message}`);
      }
    },
    getSessionStats: () => {
      const label = createLabel(entry);
      try {
        const rootPath = resolvePiPath(entry, options);
        // One stats row per JSONL file (a real pi session), not per slug directory.
        const files = collectSessionDirs(rootPath).flatMap((dirPath) => collectJsonlFiles(dirPath));
        const cache = adapterRowCache(entry.agent, entry.alias, options.statsCacheDir);
        return statsWithCache(files, (f) => extractPiStats(f, entry), cache);
      } catch (error) {
        const message = errorMessage(error);
        throw new Error(message.includes(label) ? message : `${label} ${message}`);
      }
    },
    getUsage: (window) => {
      const label = createLabel(entry);
      try {
        let skipped = false;
        const dirs = collectSessionDirs(resolvePiPath(entry, options), (path) => {
          if (!isNetworkPath(path)) return false;
          skipped = true;
          return true;
        });
        const files = dirs.flatMap((dirPath) => collectJsonlFiles(dirPath));
        const result = extractPiUsage(files, { host: "", agent: entry.agent, alias: entry.alias, window });
        if (skipped) result.source.failed ??= `Pi session directory ${NOT_READ}`;
        return result;
      } catch (error) {
        const message = errorMessage(error);
        throw new Error(message.includes(label) ? message : `${label} ${message}`);
      }
    },
    searchSessions: (query: SearchQuery): SessionSummary[] => {
      const label = createLabel(entry);
      try {
        const rootPath = resolvePiPath(entry, options);
        const sessionDirs = collectSessionDirs(rootPath);
        const needle = query.text.toLowerCase();
        const results: SessionSummary[] = [];
        const digests = openPiDigests(entry.alias, options.listCacheDir);

        for (const dirPath of sessionDirs) {
          try {
            const session = parsePiSession(dirPath, entry, digests);
            const titleMatch = session.title.toLowerCase().includes(needle);
            if (titleMatch || sessionContentContains(dirPath, needle)) {
              results.push(session);
            }
          } catch {
            // Skip dirs that fail to parse
          }
        }

        digests.close();
        return sortByIsoDesc(results, "updated_at");
      } catch (error) {
        const message = errorMessage(error);
        if (message.includes(label)) {
          throw new Error(message);
        }
        throw new Error(`${label} ${message}`);
      }
    },
    getSessionDetail: async (
      sessionId: string,
      opts: SessionReadOptions
    ): Promise<SessionDetail | null> => {
      const label = createLabel(entry);
      const rootPath = resolvePiPath(entry, options);
      const sessionDirs = collectSessionDirs(rootPath);

      for (const dirPath of sessionDirs) {
        const dirId = basename(dirPath);
        if (dirId === sessionId) {
          const messages = parsePiMessages(dirPath, label, opts);
          const digests = openPiDigests(entry.alias, options.listCacheDir);
          const summary = parsePiSession(dirPath, entry, digests);
          digests.close();

          return { ...summary, messages };
        }
      }

      // Not-found is a normal result (Adapter contract): callers null-check.
      // Throwing here broke alias-scan and legacy export null-handling.
      return null;
    },
    listSessionsByTimeRange: (opts: TimeRangeOptions): SessionSummary[] => {
      const label = createLabel(entry);
      try {
        // Default to the full epoch window. since/until are ms-epoch; we
        // compare against updated_at (ISO-8601 → ms). updated_at is derived
        // from the max record.timestamp across all events in the session dir.
        const sinceMs = opts.since != null ? opts.since : 0;
        const untilMs = opts.until != null ? opts.until : 8640000000000000;
        const skipId = opts.skipSessionId;

        const rootPath = resolvePiPath(entry, options);
        const sessionDirs = collectSessionDirs(rootPath);

        let results: SessionSummary[] = [];
        const digests = openPiDigests(entry.alias, options.listCacheDir);
        for (const dirPath of sessionDirs) {
          try {
            const session = parsePiSession(dirPath, entry, digests);
            if (skipId === session.id) continue;

            const updatedMs = Date.parse(session.updated_at);
            if (Number.isNaN(updatedMs)) continue;
            if (updatedMs < sinceMs || updatedMs > untilMs) continue;
            results.push(session);
          } catch {
            // Skip dirs that fail to parse
          }
        }

        digests.close();
        results = sortByIsoDesc(results, "updated_at");
        // limit: 0 or undefined means "all"
        if (opts.limit && opts.limit > 0) {
          results = results.slice(0, opts.limit);
        }
        return results;
      } catch (error) {
        const message = errorMessage(error);
        if (message.includes(label)) {
          throw new Error(message);
        }
        throw new Error(`${label} ${message}`);
      }
    },
    toolSearchSessions: (query: ToolSearchQuery): SessionSummary[] => {
      const label = createLabel(entry);
      try {
        const needle = query.tool.toLowerCase();
        const rootPath = resolvePiPath(entry, options);
        const sessionDirs = collectSessionDirs(rootPath);
        const results: SessionSummary[] = [];
        const digests = openPiDigests(entry.alias, options.listCacheDir);

        for (const dirPath of sessionDirs) {
          try {
            if (sessionUsesTool(dirPath, needle)) {
              results.push(parsePiSession(dirPath, entry, digests));
            }
          } catch {
            // Skip dirs that fail to parse
          }
        }

        digests.close();
        return sortByIsoDesc(results, "updated_at");
      } catch (error) {
        const message = errorMessage(error);
        if (message.includes(label)) {
          throw new Error(message);
        }
        throw new Error(`${label} ${message}`);
      }
    },
    forkSession: async (
      sourceSessionId: string,
      destAgent: string,
      destAlias: string
    ): Promise<ForkResult> => {
      // STUB: native write to pi session storage is deferred (R-18).
      // Mirror zcode forkSession — return a well-formed ForkResult.
      return {
        newSessionId: `pi-fork-${Date.now()}`,
        parentSessionId: sourceSessionId,
        destAgent,
        destAlias,
        forkedAt: new Date().toISOString(),
      };
    },
    destroy: () => {
      // No-op for JSONL-based adapter (no handles to release).
    },
    findSimilarSessions: async (): Promise<SimilarSessionResult[]> => [
      {
        sessionId: "",
        title: "",
        score: 0,
        rank: 0,
        matchType: "none",
        matchedChunks: 0,
        note: "Not yet supported",
      },
    ],
  };
}

/** pi stores sessions under ~/.pi/agent/sessions; ~/.pi/sessions is the older layout. */
export function defaultPiSessionsDir(home: string = homedir(), onNetwork?: (path: string) => string | null): string {
  const agentPath = join(home, ".pi", "agent", "sessions");
  // `oas skills` (plan A4): a dir on a network disk is not stat-ed, it is taken as it is
  if (onNetwork?.(agentPath)) return agentPath;
  return safeStat(agentPath)?.isDirectory() ? agentPath : join(home, ".pi", "sessions");
}

function resolvePiPath(entry: OtherAgentEntry, options: PiAdapterOptions): string {
  const rawPath = entry.path;
  if (rawPath !== undefined && typeof rawPath !== "string") {
    throw new Error(`Pi path must be a non-empty string`);
  }
  if (typeof rawPath === "string" && rawPath.trim().length === 0) {
    throw new Error(`Pi path must be a non-empty string`);
  }

  const configured = typeof rawPath === "string" ? rawPath : undefined;
  const home = options.homeDir ?? homedir();
  const defaultPath = configured ?? options.defaultPath ?? defaultPiSessionsDir(home);
  const resolved = resolvePath(defaultPath, options.configDir);

  const stat = safeStat(resolved);
  if (!stat) {
    throw new Error(`Pi sessions path not found: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Pi sessions path is not a directory: ${resolved}`);
  }
  return resolved;
}

/**
 * Collect all session directories (slug dirs containing .jsonl files).
 */
function collectSessionDirs(rootPath: string, skip?: (path: string) => boolean): string[] {
  const dirs: string[] = [];
  const entries = safeStat(rootPath);
  if (!entries || !entries.isDirectory()) return dirs;

  const { readdirSync, statSync } = require("node:fs");
  for (const name of readdirSync(rootPath)) {
    if (name.startsWith(".")) continue;
    const fullPath = join(rootPath, name);
    if (skip?.(fullPath)) continue;
    try {
      if (statSync(fullPath).isDirectory()) {
        // Check if directory contains .jsonl files
        const files = readdirSync(fullPath).filter((f: string) => f.endsWith(".jsonl"));
        if (files.length > 0) {
          dirs.push(fullPath);
        }
      }
    } catch {
      // Skip inaccessible dirs
    }
  }
  return dirs;
}

function parsePiSession(dirPath: string, entry: OtherAgentEntry, digests: PiDigests): SessionSummary {
  const sessionId = basename(dirPath);
  const files = collectJsonlFiles(dirPath);

  // Merge the per-file digests in file order
  let title: string | undefined;
  let messageCount = 0;
  let minTimestamp: string | undefined;
  let maxTimestamp: string | undefined;
  let parentSessionId: string | undefined;

  for (const filePath of files) {
    const digest = digests.of(filePath, sessionId);
    title ||= digest.title;
    parentSessionId ||= digest.parentSessionId;
    messageCount += digest.messageCount;
    if (digest.min) minTimestamp = minTimestamp ? minIso(minTimestamp, digest.min) : digest.min;
    if (digest.max) maxTimestamp = maxTimestamp ? maxIso(maxTimestamp, digest.max) : digest.max;
  }

  if (!minTimestamp || !maxTimestamp) {
    // Fallback: use directory mtime
    const { statSync } = require("node:fs");
    try {
      const stat = statSync(dirPath);
      const fallback = new Date(stat.mtimeMs).toISOString();
      minTimestamp = fallback;
      maxTimestamp = fallback;
    } catch {
      throw new Error(`Pi timestamps missing for ${sessionId} and cannot stat dir`);
    }
  }

  return {
    id: sessionId,
    agent: "pi",
    alias: entry.alias,
    title: title && title.length > 0 ? title : sessionId,
    created_at: minTimestamp,
    updated_at: maxTimestamp,
    message_count: messageCount,
    storage: "jsonl",
    ...(parentSessionId ? { parentSessionId } : {}),
  };
}

/**
 * Safely coerce an unknown value to a non-empty string, or return undefined.
 * Mirrors claude.ts readOptionalString.
 */
function readOptionalString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function buildPiMessage(
  record: PiRecord,
  filePath: string,
  lineNo: number,
  label: string,
  stripTools: boolean
): SessionMessage | null {
  if (record.type !== "message" || !record.message) return null;

  const role = record.message.role;
  if (role !== "user" && role !== "assistant") return null;

  const context = `${label} timestamp invalid in ${filePath}:${lineNo}`;
  const created_at = record.timestamp
    ? normalizeTimestamp(record.timestamp, context)
    : new Date().toISOString();

  const parts: SessionPart[] = [];
  const content = record.message.content;

  if (Array.isArray(content)) {
    for (const part of content) {
      if (stripTools && part.type === "tool") continue;
      parts.push(mapContentPart(part));
    }
  } else if (typeof content === "string") {
    parts.push({ type: "text", text: content });
  }

  const message: SessionMessage = {
    id: record.id ?? `${filePath}:${lineNo}`,
    role: role as "user" | "assistant",
    created_at,
    parts,
  };

  const modelID = readOptionalString(record.message.model);
  const agentField = readOptionalString(record.message.agent);
  if (modelID) message.modelID = modelID;
  if (agentField) message.agent = agentField;

  return message;
}

function parsePiMessages(
  dirPath: string,
  label: string,
  opts: SessionReadOptions = {}
): SessionMessage[] {
  const mode = opts.mode;
  const stripTools = mode === "all_no_tools";
  const isLastMessage = mode === "last_message";
  const selection = !isLastMessage && !stripTools ? opts.selection : undefined;
  const effectiveUserOnly = !isLastMessage && !stripTools && Boolean(opts.userOnly || selection?.userOnly);
  const targetRole = effectiveUserOnly
    ? opts.role && opts.role !== "user"
      ? "__none__"
      : "user"
    : !isLastMessage && !stripTools
      ? opts.role
      : undefined;

  if (targetRole === "__none__") return [];
  if (selection?.mode === "first" && selection.count !== undefined && selection.count <= 0) {
    return [];
  }
  if (selection?.mode === "last" && selection.count !== undefined && selection.count < 0) {
    return [];
  }

  const isFirst = selection?.mode === "first" && selection.count !== undefined;
  const firstLimit = isFirst ? selection.count! : Infinity;
  const isLastN = selection?.mode === "last" && selection.count !== 0;
  const lastLimit = isLastN ? (selection.count ?? 10) : 0;
  const isRange = selection?.mode === "range";
  const rangeStart = isRange ? Math.max(0, (selection.start ?? 1) - 1) : 0;
  const rangeEnd = isRange ? selection.end : undefined;
  // When selection is unbounded (all / user-only / last:0 / first:undefined / all_no_tools),
  // we can filter by targetRole inline so non-matching roles do not consume MAX_DETAIL_BYTES.
  const filterRoleInline = Boolean(targetRole) && !isFirst && !isLastN && !isRange;

  const files = collectJsonlFiles(dirPath);
  const messages: SessionMessage[] = [];
  let lastMessage: SessionMessage | null = null;
  let accumulatedBytes = 2; // "[]"
  let msgIndex = 0;
  let stopReading = false;

  for (const filePath of files) {
    if (stopReading) break;
    let lineNo = 0;

    forEachJsonlLine(filePath, (raw) => {
      lineNo += 1;
      let record: PiRecord;
      try {
        record = JSON.parse(raw) as PiRecord;
      } catch {
        return;
      }

      const message = buildPiMessage(record, filePath, lineNo, label, stripTools);
      if (!message) return;

      if (isLastMessage) {
        lastMessage = message;
        return;
      }

      if (filterRoleInline && message.role !== targetRole) {
        return;
      }

      if (isRange) {
        const idx = msgIndex;
        msgIndex += 1;
        if (idx < rangeStart) return;
        if (rangeEnd !== undefined && idx >= rangeEnd) {
          stopReading = true;
          return false;
        }
      }

      if (isLastN) {
        if (messages.length >= lastLimit) {
          messages.shift();
        }
        messages.push(message);
        return;
      }

      const msgBytes = Buffer.byteLength(JSON.stringify(message), "utf8") + (messages.length > 0 ? 1 : 0);
      if (accumulatedBytes + msgBytes > MAX_DETAIL_BYTES) {
        stopReading = true;
        return false;
      }

      accumulatedBytes += msgBytes;
      messages.push(message);

      if (isFirst && messages.length >= firstLimit) {
        stopReading = true;
        return false;
      }
    });
  }

  if (isLastMessage) {
    return lastMessage ? [lastMessage] : [];
  }

  if (targetRole && !filterRoleInline) {
    return messages.filter((m) => m.role === targetRole);
  }

  return messages;
}

/**
 * Map a raw pi content part onto the unified SessionPart union.
 * Mirrors zcode mapParts: text/tool/reasoning are first-class, anything
 * else passes through verbatim.
 */
function mapContentPart(part: PiContentPart): SessionPart {
  const t = part.type;
  if (t === "text") {
    const text = "text" in part && typeof part.text === "string" ? part.text : "";
    return { type: "text", text };
  }
  if (t === "tool") {
    const p = part as { type: "tool"; tool?: string; state?: Record<string, unknown> };
    return {
      type: "tool",
      tool: typeof p.tool === "string" ? p.tool : "",
      state: p.state ?? {},
    };
  }
  if (t === "reasoning") {
    const text = "text" in part && typeof part.text === "string" ? part.text : "";
    return { type: "reasoning", text };
  }
  // Unknown part type — pass through verbatim.
  return part as SessionPart;
}

/**
 * Stream `.jsonl` files inside a pi session directory and return true if any
 * line contains `needle` (already lowercased). Stops on first match.
 */
function sessionContentContains(dirPath: string, needle: string): boolean {
  const files = collectJsonlFiles(dirPath);
  for (const filePath of files) {
    let matched = false;
    forEachJsonlLine(filePath, (raw) => {
      if (raw.toLowerCase().includes(needle)) {
        matched = true;
        return false;
      }
    });
    if (matched) return true;
  }
  return false;
}

/**
 * Determine whether any event in the session dir contains a tool-call
 * content part whose `tool` name case-insensitively contains `needle`.
 * Mirror of zcode toolSearchSessions (LOWER(tool_name) LIKE).
 */
function sessionUsesTool(dirPath: string, needle: string): boolean {
  const files = collectJsonlFiles(dirPath);
  for (const filePath of files) {
    let found = false;
    forEachJsonlLine(filePath, (raw) => {
      let record: PiRecord;
      try {
        record = JSON.parse(raw) as PiRecord;
      } catch {
        return;
      }

      if (record.type !== "message" || !record.message) return;
      const content = record.message.content;
      if (!Array.isArray(content)) return;

      for (const part of content) {
        if (part.type === "tool") {
          const toolName = (part as { tool?: string }).tool ?? "";
          if (toolName.toLowerCase().includes(needle)) {
            found = true;
            return false;
          }
        }
      }
    });
    if (found) return true;
  }
  return false;
}
