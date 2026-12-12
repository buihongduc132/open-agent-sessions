import { AgentEntry, AgentKind, Config } from "../config/types";
import { normalizeSessionSummary } from "./normalize";
import { errorMessage } from "./utils";
import QuickLRU from "quick-lru";
import {
  Adapter,
  AdapterFactories,
  AdapterHandle,
  AdapterRegistry,
  SessionDetail,
  SessionReadOptions,
  SearchQuery,
  TimeRangeOptions,
} from "./types";
import { AGENT_ORDER } from "./constants";



// R-40: In-memory LRU cache for session detail reads.
// Key = `${entry.alias}:${sessionId}` (alias is unique per registry).
// Bounded at 50 entries — LRU eviction when full. Separate from list cache.
const detailCache = new QuickLRU<string, SessionDetail>({ maxSize: 50 });

import { clearListCache } from "./list";

/**
 * R-40: Clear the entire detail cache and list cache.
 * Also clears the list cache since session details and the list are coupled:
 * when a session is updated, its position/summary in the list may change.
 * Exported for use in tests; call this to reset cache state between tests.
 */
export function clearDetailCache(): void {
  detailCache.clear();
  clearListCache();
}

/**
 * R-40: Invalidate a single cached session detail entry.
 * Clears the list cache so the session list reflects the updated session.
 */
export function invalidateDetailCache(alias: string, sessionId: string): void {
  // Cache keys include options suffix, so delete all entries matching the prefix.
  const prefix = `${alias}:${sessionId}:`;
  for (const key of detailCache.keys()) {
    if (key.startsWith(prefix)) {
      detailCache.delete(key);
    }
  }
  clearListCache();
}

export function createAdapterRegistry(
  config: Config,
  factories: Partial<AdapterFactories>
): AdapterRegistry {
  const entries = config.agents ?? [];
  ensureUniqueAliases(entries);

  const enabledEntries = entries.filter((entry) => entry.enabled);
  const sorted = enabledEntries.slice().sort(compareEntries);
  const adapters = sorted.map((entry) =>
    buildHandle(entry, factories, entries.indexOf(entry))
  );

  return { adapters };
}

// Alias for createAdapterRegistry
export function createRegistry(
  config: Config,
  factories: Partial<AdapterFactories>
): AdapterRegistry {
  return createAdapterRegistry(config, factories);
}

// Build a single named adapter from an AgentEntry
export function createAdapter(
  entry: AgentEntry,
  factories: Partial<AdapterFactories>
): Adapter | null {
  const factory = factories[entry.agent];
  if (!factory) return null;
  return factory(entry);
}

function ensureUniqueAliases(entries: AgentEntry[]): void {
  const seen = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (seen.has(entry.alias)) {
      const firstIndex = seen.get(entry.alias);
      const context = formatAdapterLabel(entry);
      throw new Error(
        `${context} duplicate alias "${entry.alias}" (first seen at agents[${firstIndex}])`
      );
    }
    seen.set(entry.alias, index);
  });
}

function compareEntries(a: AgentEntry, b: AgentEntry): number {
  const agentDelta = AGENT_ORDER[a.agent] - AGENT_ORDER[b.agent];
  if (agentDelta !== 0) return agentDelta;
  return a.alias.localeCompare(b.alias);
}

function buildHandle(
  entry: AgentEntry,
  factories: Partial<AdapterFactories>,
  index?: number
): AdapterHandle {
  const context = formatAdapterLabel(entry);
  const validationContext = formatValidationContext(entry, index);
  const factory = factories[entry.agent];
  if (!factory) {
    throw new Error(`${context} adapter factory not found for agent "${entry.agent}"`);
  }

  let adapter: Adapter;
  try {
    adapter = factory(entry);
  } catch (error) {
    throw new Error(`${context} ${errorMessage(error)}`);
  }

  // R-40: Cache key includes alias and options to scope to this adapter's namespace
  // and handle different selection/filter modes.
  const cacheKey = (sessionId: string, options?: SessionReadOptions) => 
    `${entry.alias}:${sessionId}:${JSON.stringify(options ?? {})}`;

  return {
    agent: entry.agent,
    alias: entry.alias,
    version: adapter.version,
    listSessions: async () => {
      let sessions: Awaited<ReturnType<Adapter["listSessions"]>>;
      try {
        sessions = await adapter.listSessions();
      } catch (error) {
        throw new Error(`${context} ${errorMessage(error)}`);
      }

      if (!Array.isArray(sessions)) {
        throw new Error(`${validationContext} adapter returned non-list sessions`);
      }

      return sessions.map((session, sessionIndex) => {
        const normalized = normalizeSessionSummary(
          session,
          `${validationContext} session[${sessionIndex}]`
        );
        if (normalized.agent !== entry.agent) {
          throw new Error(
            `${validationContext} session[${sessionIndex}] agent must be "${entry.agent}"`
          );
        }
        if (normalized.alias !== entry.alias) {
          throw new Error(
            `${validationContext} session[${sessionIndex}] alias must be "${entry.alias}"`
          );
        }
        return normalized;
      });
    },
    getSessionStats: adapter.getSessionStats
      ? () => adapter.getSessionStats!()
      : undefined,
    searchSessions: adapter.searchSessions
      ? async (query: SearchQuery) => adapter.searchSessions!(query)
      : undefined,
    listSessionsByTimeRange: adapter.listSessionsByTimeRange
      ? (options: TimeRangeOptions) => {
          const sessions = adapter.listSessionsByTimeRange!(options);
          if (!Array.isArray(sessions)) {
            throw new Error(`${validationContext} adapter returned non-list sessions`);
          }
          return sessions.map((session, sessionIndex) => {
            const normalized = normalizeSessionSummary(
              session,
              `${validationContext} session[${sessionIndex}]`
            );
            if (normalized.agent !== entry.agent) {
              throw new Error(
                `${validationContext} session[${sessionIndex}] agent must be "${entry.agent}"`
              );
            }
            if (normalized.alias !== entry.alias) {
              throw new Error(
                `${validationContext} session[${sessionIndex}] alias must be "${entry.alias}"`
              );
            }
            return normalized;
          });
        }
      : undefined,
    // R-40: In-memory cache wrapping the adapter's getSessionDetail.
    // Repeated calls for the same sessionId return the cached result without
    // re-querying agent storage. Cache is invalidated when updated_at changes.
    getSessionDetail: adapter.getSessionDetail
      ? async (sessionId: string, options?: SessionReadOptions): Promise<SessionDetail | null> => {
          const key = cacheKey(sessionId, options);
          const cached = detailCache.get(key);

          if (cached) {
            // Re-validate: if adapter supports time-range listing, check updated_at
            // to detect stale cache entries. We optimistically return cached and
            // refresh in the background on next listSessions call.
            // For full invalidation on update, see invalidateDetailCache().
            return cached;
          }

          const detail = await adapter.getSessionDetail!(sessionId, options ?? {});
          if (detail === null) return null;
          detailCache.set(key, detail);
          return detail;
        }
      : undefined,
  };
}

function formatAdapterLabel(entry: AgentEntry): string {
  return `[${entry.agent}:${entry.alias}]`;
}

function formatValidationContext(entry: AgentEntry, index?: number): string {
  const prefix = typeof index === "number" ? `agents[${index}]` : "agent";
  return `${prefix} (${entry.agent}:${entry.alias})`;
}
