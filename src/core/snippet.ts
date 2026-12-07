/**
 * oas-index-sync T1/T2: snippet builder, secret redaction, per-session snippet cache.
 * Scaffold shells: GREEN implements (contract: flow/plans/2026-12-07-index-sync.md).
 */
import { homedir } from "node:os";
import { join } from "node:path";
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

/** Replace token-like secrets (ghp_, sk-, xox[bp]-, Bearer, AKIA...) with a placeholder [G2]. */
export function redactSecrets(_text: string): string {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync redactSecrets");
}

/** First user text + last assistant text (text parts only), redacted, length <= SNIPPET_MAX; "" when no user text [Q1]. */
export function buildSnippet(_messages: SessionMessage[]): string {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync buildSnippet");
}

export interface AttachSnippetsOpts {
  /** Default SNIPPET_CAP. */
  cap?: number;
}

/**
 * Attach `snippet` to each row. Cache key `agent:alias:id:updated_at`; cache hit = no load call.
 * New rows ordered updated_at desc before the cap; rows over the cap and rows whose load throws get `snippet: ""`.
 * Cache saved atomically (temp + rename, 0600, dir 0700) after every batch of SNIPPET_BATCH loads and keeps ONLY
 * keys of the rows passed in. Returns rows in INPUT order.
 */
export async function attachSnippets(
  _rows: SessionSummary[],
  _load: (row: SessionSummary) => Promise<SessionMessage[]>,
  _cachePath: string,
  _opts?: AttachSnippetsOpts,
): Promise<SessionSummary[]> {
  throw new Error("NOT_IMPLEMENTED: oas-index-sync attachSnippets");
}
