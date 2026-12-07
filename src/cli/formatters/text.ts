/**
 * Text formatters for CLI output
 * 
 * Provides human-readable output formatting for:
 * - Session lists (table format)
 * - Session details (conversation format)
 * - Message formatting with role badges
 * - Tool visibility handling
 * - Timestamp display in local timezone
 * - ID truncation for readability
 */

import { ageText } from "../../core/index-sync";
import { SessionSummary, SessionDetail, SessionMessage, SessionPart } from "../../core/types";
import { formatRoleBadge, formatMetadata } from "../utils/colors";
import { normalizeTitle } from "../utils/agents";
import { sanitizeTitle } from "../utils/format";
import { formatMessagesJson } from "./json";

// ============================================================================
// Types
// ============================================================================

export interface ReadQuery {
  agent: string;
  alias: string;
  id: string;
}

export interface TextFormatterOptions {
  showTools?: boolean;
  verbose?: boolean;
}

// ============================================================================
// Session List Formatting
// ============================================================================

/**
 * Format a single session row for the sessions list
 * 
 * Format: [agent:alias] TITLE                    SESSION_ID    MSG   LAST_ACTIVITY
 * 
 * When title is empty/missing, uses session ID as title with different layout:
 * Format: [agent:alias] SESSION_ID...            MSG   LAST_ACTIVITY
 */
export interface FormatSessionRowOptions {
  full?: boolean;
  showAlias?: boolean;
}

export function formatSessionRow(session: SessionSummary, opts?: FormatSessionRowOptions, _index?: number, _arr?: SessionSummary[]): string {
  const showAlias = opts?.showAlias ?? false;
  const isDefault = session.alias === "default";
  const label = showAlias || !isDefault
    ? `[${session.agent}:${session.alias}]`
    : `[${session.agent}]`;
  const roleTag = session.parentSessionId ? "[sub]" : "[main]";
  const rawTitle = session.title.trim().length > 0 ? session.title : session.id;
  const title = rawTitle === session.id ? rawTitle : sanitizeTitle(rawTitle);

  const base = title === session.id
    ? `${label} ${roleTag} ${session.id}`
    : `${label} ${roleTag} ${title} (${session.id})`;
  const row = withHostMarks(base, session);

  const body = opts?.full ? row : truncateText(row, 100);
  return withSyncedSuffix(body, session);
}

/**
 * Format multiple sessions as a table (one row per line)
 */
export function formatSessionsTable(sessions: SessionSummary[]): string {
  if (sessions.length === 0) {
    return "No sessions found.\n";
  }
  return sessions.map((s) => formatSessionRow(s)).join("\n") + "\n";
}

/**
 * Format sessions as JSON (re-export from json.ts)
 */
export { formatSessionsJson } from "./json";

// ============================================================================
// Session Detail Formatting
// ============================================================================

/**
 * Format session detail for the read command
 * 
 * Includes:
 * - Session header (id, title, timestamps, message count, storage)
 * - Warning (if any)
 * - Messages (if any)
 */
export function formatSessionDetail(
  detail: SessionDetail,
  target: ReadQuery,
  options?: TextFormatterOptions
): string {
  const lines: string[] = [];

  // Verbose mode: legacy full-detail format
  if (options?.verbose) {
    const title = normalizeTitle(detail.title, detail.id);
    const agentAlias = `[${detail.agent}:${detail.alias}]`;
    lines.push(`Session ${agentAlias}`);
    lines.push(`id: ${detail.id}`);
    lines.push(`title: ${title}`);
    if (detail.parentSessionId !== undefined) {
      lines.push(`parent: ${detail.parentSessionId}`);
    }
    lines.push(`created_at: ${formatLocalTimestamp(detail.created_at)}`);
    lines.push(`updated_at: ${formatLocalTimestamp(detail.updated_at)}`);
    lines.push(`message_count: ${detail.message_count}`);
    lines.push(`storage: ${detail.storage}`);
    lines.push("");

    if (detail.warning) {
      lines.push(`Warning: ${detail.warning}`);
      lines.push("");
    }

    const messages = detail.messages ?? [];
    if (messages.length > 0) {
      lines.push(`Messages (${messages.length}):`);
      lines.push("---");
      for (const message of messages) {
        lines.push(...formatMessage(message, options));
        lines.push("---");
      }
    }
    // If no messages, show metadata only (no "No messages." text)
    return lines.join("\n");
  }

  // Default: compact conversation view
  // Header: title (or id fallback) + [agent:alias] id (+ parent inline)
  const title = normalizeTitle(detail.title, detail.id);
  lines.push(title);
  const parentSuffix =
    detail.parentSessionId !== undefined ? ` (parent: ${detail.parentSessionId})` : "";
  lines.push(`[${detail.agent}:${detail.alias}] ${detail.id}${parentSuffix}`);
  lines.push("");

  if (detail.warning) {
    lines.push(`Warning: ${detail.warning}`);
    lines.push("");
  }

  const messages = detail.messages ?? [];
  for (const message of messages) {
    lines.push(...formatMessage(message, options));
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format session detail as JSON (re-export from json.ts)
 * 
 * Note: Tool visibility is controlled by the adapter's filtering based on the
 * read mode. The formatter respects the adapter's output.
 */
export function formatSessionDetailJson(
  detail: SessionDetail,
  options?: TextFormatterOptions
): string {
  return formatMessagesJson(detail, { includeTools: options?.showTools });
}

// ============================================================================
// Message Formatting
// ============================================================================

/**
 * Format a single message with role badge, timestamp, and content
 * 
 * Format:
 *   > USER (agent/model) @ timestamp
 *   
 *   message content...
 */
export function formatMessage(
  message: SessionMessage,
  options?: TextFormatterOptions
): string[] {
  const lines: string[] = [];
  const roleBadge = formatRoleBadge(message.role);

  if (options?.verbose) {
    // Legacy: full timestamp + agent/model metadata
    const timestamp = formatLocalTimestamp(message.created_at);
    let agentModel = "";
    if (message.agent || message.modelID) {
      const agent = message.agent || "";
      const model = message.modelID || "";
      agentModel = ` (${agent}/${model})`;
    }
    const metadata = formatMetadata(`${agentModel} @ ${timestamp}`);
    lines.push(`${roleBadge}${metadata}`);
    lines.push("");
  } else {
    // Compact: short HH:MM time + optional (agent) attribution tag
    const shortTime = formatShortTime(message.created_at);
    const agentTag = message.agent ? ` ${formatMetadata(`(${message.agent})`)}` : "";
    lines.push(`${roleBadge} ${formatMetadata(shortTime)}${agentTag}`);
    lines.push("");
  }

  for (const part of message.parts) {
    lines.push(...formatPart(part, options));
  }

  return lines;
}

/**
 * Format a message part
 * 
 * - text: Indented text content
 * - tool: Tool name and status (hidden by default, shown with --tools)
 * - reasoning: Indented reasoning content
 */
export function formatPart(
  part: SessionPart,
  options?: TextFormatterOptions
): string[] {
  if (part.type === "text") {
    const text = (part as { text: string }).text.trim();
    return text.split("\n").map((line) => `  ${line}`);
  }

  if (part.type === "tool") {
    const toolPart = part as { tool: string; state: Record<string, unknown> };
    
    // By default, hide tool messages unless showTools is true
    if (!options?.showTools) {
      return [];
    }
    
    // Show tool name and status when --tools flag is used
    const status = toolPart.state?.status ?? "unknown";
    return [`  [tool: ${toolPart.tool} - ${status}]`];
  }

  if (part.type === "reasoning") {
    // Hidden by default (compact conversation mode); shown with --verbose
    if (!options?.verbose) {
      return [];
    }
    const reasoningPart = part as { text: string };
    return [`  [reasoning]`, ...reasoningPart.text.trim().split("\n").map((l) => `    ${l}`)];
  }

  // Unknown part type
  return [`  [${part.type}]`];
}

// ============================================================================
// Timestamp Formatting
// ============================================================================

/**
 * Format a timestamp as relative time
 * 
 * Examples: "just now", "5m ago", "2h ago", "3d ago", "2024-01-15"
 */
export function formatRelativeTime(timestamp: string): string {
  const now = Date.now();
  const then = new Date(timestamp).getTime();
  const diffMs = now - then;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

/**
 * Format a timestamp as short local time (HH:MM) — compact conversation mode
 */
export function formatShortTime(timestamp: string): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * Format a timestamp in local timezone
 *
 * Format: "2024-01-15 14:30:45"
 */
export function formatLocalTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * Format a timestamp as local date only
 * 
 * Format: "2024-01-15"
 */
export function formatLocalDate(timestamp: string): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// ============================================================================
// ID and Text Truncation
// ============================================================================

/**
 * Truncate an ID for readability
 * 
 * If ID is longer than maxLength, truncate and add "..."
 */
export function truncateId(id: string, maxLength: number = 20): string {
  if (id.length <= maxLength) {
    return id;
  }
  return id.substring(0, maxLength) + "...";
}

/**
 * Truncate text for display
 * 
 * If text is longer than maxLength, truncate and add "..."
 */
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.substring(0, maxLength - 3) + "...";
}

// ============================================================================
// Simple Session Row Formatting (shared across CLI commands)
// ============================================================================

/**
 * Format a session as a single-line summary: `[agent:alias] title (id)`
 *
 * When title is empty/missing, shows only the ID: `[agent:alias] id`
 *
 * Used by search.ts, children.ts, and tree.ts (whereas the table-formatted
 * `formatSessionRow` above is used by list.ts and sessions.ts).
 */
export function formatSessionRowSimple(session: { agent: string; alias: string; id: string; title: string; host?: string; stale?: boolean; synced_at?: string }): string {
  const label = `[${session.agent}:${session.alias}]`;
  const rawTitle = session.title.trim().length > 0 ? session.title : session.id;
  const title = rawTitle === session.id ? rawTitle : sanitizeTitle(rawTitle);
  if (title === session.id) {
    return withSyncedSuffix(withHostMarks(`${label} ${session.id}`, session), session);
  }
  return withSyncedSuffix(withHostMarks(`${label} ${title} (${session.id})`, session), session);
}

/** Index-sync mark: ` (synced <age> ago)` only when synced_at is set; appended after any truncation. */
function withSyncedSuffix(row: string, session: { synced_at?: string }): string {
  return session.synced_at !== undefined ? `${row} (synced ${ageText(session.synced_at)} ago)` : row;
}

/** Multi-host marks: `[host] ` prefix when host set, ` (stale)` suffix when stale. */
function withHostMarks(row: string, session: { host?: string; stale?: boolean }): string {
  const tagged = session.host ? `[${session.host}] ${row}` : row;
  return session.stale ? `${tagged} (stale)` : tagged;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Format errors for display
 */
export function formatErrors(errors: Array<{ agent: string; alias: string; message: string }>): string {
  if (errors.length === 0) {
    return "";
  }
  return (
    errors
      .map((error) => {
        const label = `[${error.agent}:${error.alias}]`;
        const message = error.message;
        if (message.includes(label)) {
          return message;
        }
        return `${label} ${message}`;
      })
      .join("\n") + "\n"
  );
}
