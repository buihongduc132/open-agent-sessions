/**
 * oas-index-sync T1/T2: snippet builder, secret redaction, per-session snippet cache.
 * Scaffold shells: GREEN implements (contract: flow/plans/2026-12-07-index-sync.md).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionMessage, SessionSummary } from "./types";

/** Max snippet length in chars [Q1]. */
export const SNIPPET_MAX = 500;
/** Max NEW snippet reads per attachSnippets call (rest fill next run) [U2]. */
export const SNIPPET_CAP = 200;
/** Concurrency and per-save batch size [U2]. */
export const SNIPPET_BATCH = 8;
/** Snippet cache file / dir modes [G1] [G2]. */
export const SNIPPET_FILE_MODE = 0o600;
export const SNIPPET_DIR_MODE = 0o700;

/** `~/.cache/oas/snippets.json` (honours XDG_CACHE_HOME). */
export function defaultSnippetCachePath(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".cache");
  return join(base, "oas", "snippets.json");
}

const REDACTION = "[REDACTED]";

/** Secret token patterns [G2]. */
const SECRET_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /xox[abprs]-[A-Za-z0-9-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
];

/** Replace token-like secrets (ghp_, sk-, xox[bp]-, Bearer, AKIA...) with a placeholder [G2]. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, REDACTION);
  return out;
}

function textOf(message: SessionMessage): string {
  return message.parts
    .filter((p) => p.type === "text" && typeof (p as { text?: unknown }).text === "string")
    .map((p) => (p as { text: string }).text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** First user text + last assistant text (text parts only), redacted, length <= SNIPPET_MAX; "" when no user text [Q1]. */
export function buildSnippet(messages: SessionMessage[]): string {
  const firstUser = messages.map((m) => (m.role === "user" ? textOf(m) : "")).find((t) => t.length > 0);
  if (!firstUser) return "";
  let lastAssistant = "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "assistant") {
      const t = textOf(messages[i]);
      if (t.length > 0) {
        lastAssistant = t;
        break;
      }
    }
  }
  // Redact first, then cut, so a token cut in half never leaks its prefix.
  const joined = redactSecrets(lastAssistant ? `${firstUser} | ${lastAssistant}` : firstUser);
  return joined.slice(0, SNIPPET_MAX);
}

export interface AttachSnippetsOpts {
  /** Default SNIPPET_CAP. */
  cap?: number;
}

function cacheKey(row: SessionSummary): string {
  return `${row.agent}:${row.alias}:${row.id}:${row.updated_at}`;
}

function readSnippetCache(path: string): Record<string, string> {
  try {
    if (!existsSync(path)) return {};
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    }
  } catch {
    // corrupt cache = start empty
  }
  return {};
}

let saveSeq = 0;

function saveSnippetCache(path: string, cache: Record<string, string>): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: SNIPPET_DIR_MODE });
  try {
    chmodSync(dir, SNIPPET_DIR_MODE);
  } catch {
    // not owner of a pre-existing dir
  }
  saveSeq += 1;
  const tmp = `${path}.${process.pid}.${saveSeq}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache), { mode: SNIPPET_FILE_MODE });
  chmodSync(tmp, SNIPPET_FILE_MODE);
  renameSync(tmp, path);
}

function updatedMs(row: SessionSummary): number {
  const t = Date.parse(row.updated_at);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Attach `snippet` to each row. Cache key `agent:alias:id:updated_at`; cache hit = no load call.
 * New rows ordered updated_at desc before the cap; rows over the cap and rows whose load throws get `snippet: ""`.
 * Cache saved atomically (temp + rename, 0600, dir 0700) after every batch of SNIPPET_BATCH loads and keeps ONLY
 * keys of the rows passed in. Returns rows in INPUT order.
 */
export async function attachSnippets(
  rows: SessionSummary[],
  load: (row: SessionSummary) => Promise<SessionMessage[]>,
  cachePath: string,
  opts?: AttachSnippetsOpts,
): Promise<SessionSummary[]> {
  const cap = opts?.cap ?? SNIPPET_CAP;
  const cache = readSnippetCache(cachePath);
  const current = new Set(rows.map(cacheKey));
  const prune = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const k of current) if (k in cache) out[k] = cache[k];
    return out;
  };

  const seen = new Set<string>();
  const fresh: SessionSummary[] = [];
  for (const row of rows) {
    const k = cacheKey(row);
    if (k in cache || seen.has(k)) continue;
    seen.add(k);
    fresh.push(row);
  }
  fresh.sort((a, b) => updatedMs(b) - updatedMs(a));
  const todo = fresh.slice(0, Math.max(0, cap));

  let dirty = Object.keys(cache).some((k) => !current.has(k));
  for (let i = 0; i < todo.length; i += SNIPPET_BATCH) {
    const batch = todo.slice(i, i + SNIPPET_BATCH);
    const results = await Promise.all(
      batch.map(async (row) => {
        try {
          return buildSnippet(await load(row));
        } catch {
          return "";
        }
      }),
    );
    batch.forEach((row, idx) => {
      cache[cacheKey(row)] = results[idx];
    });
    try {
      saveSnippetCache(cachePath, prune());
      dirty = false;
    } catch {
      // cache is best effort
    }
  }
  if (dirty) {
    try {
      saveSnippetCache(cachePath, prune());
    } catch {
      // best effort
    }
  }
  return rows.map((row) => ({ ...row, snippet: cache[cacheKey(row)] ?? "" }));
}
