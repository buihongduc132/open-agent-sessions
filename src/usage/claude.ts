import { unknownTokens } from "./dedupe";
import { contentEvidence, markCopies, tokenFallback } from "./evidence";
import { networkTarget } from "../shared/mounts";
/**
 * Claude usage extractor (plan R2): one request-level event per `message.id`; the last measured stream record wins,
 * other records count as `superseded`. Transcripts are append-only JSONL, so an optional per-file cache keeps
 * the parsed usage records (ids, timestamps, model names, numbers only — never text) plus the byte offset read,
 * and the next run reads only the appended bytes. A shrunk or replaced file is read again from the start.
 */
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { canResume, headHash, tailHash } from "../shared/file-resume";
import { projectOf } from "../stats/project";
import { Acc, base, n, nonNeg, touchedSince, type ExtractCtx, type ExtractResult } from "./extract-core";
import type { UsageEvent } from "./types";

/** [id, ts, model, input, outputTokens, thinking, cacheRead, cacheWrite, cacheWrite1h, knownKinds, evidence, total] */
type Rec = [string, string | null, string | null, number, number, number, number, number, number, boolean, string | null, number | null];

interface FileEntry {
  size: number;
  /** sha1 of the first min(4096, size) bytes when read. */
  head: string;
  /** sha1 of the (up to) 4096 bytes before `offset`. */
  tail: string;
  /** Bytes consumed (always at a line boundary). */
  offset: number;
  sessionId: string | null;
  cwd: string | null;
  anon: number;
  recs: Rec[];
}

export interface ClaudeUsageCache {
  get(file: string): FileEntry | undefined;
  set(file: string, entry: FileEntry): void;
  /** Persist, keeping only `keep` files. Never throws. */
  flush(keep: Set<string>): void;
}

const CACHE_VERSION = 5;

/** `<base>/usage/claude-<alias>.json`, base default `~/.cache/oas`. */
export function claudeUsageCachePath(alias: string, baseDir?: string): string {
  const base = baseDir ?? join(process.env.HOME || homedir(), ".cache", "oas");
  return join(base, "usage", `claude-${alias.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

/** JSON-file cache (mode 0600). Unreadable / other-version file = empty cache. */
export function claudeUsageCache(path: string): ClaudeUsageCache {
  const local = !networkTarget(path);
  let map: Map<string, FileEntry> | null = null;
  const load = () => {
    if (map) return map;
    map = new Map();
    try {
      if (local && existsSync(path)) {
        const raw = JSON.parse(readFileSync(path, "utf8"));
        if (raw?.v === CACHE_VERSION && raw.files && typeof raw.files === "object") {
          for (const [k, v] of Object.entries(raw.files as Record<string, FileEntry>)) map.set(k, v);
        }
      }
    } catch {
      map = new Map();
    }
    return map;
  };
  return {
    get: (f) => load().get(f),
    set: (f, e) => void load().set(f, e),
    flush(keep) {
      if (!local) return;
      const m = load();
      for (const k of [...m.keys()]) if (!keep.has(k)) m.delete(k);
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ v: CACHE_VERSION, files: Object.fromEntries(m) }), { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, path);
      } catch (error) {
        process.stderr.write(`oas usage: claude cache not written (${(error as Error).message})\n`);
      }
    },
  };
}

const CHUNK = 16 * 1024 * 1024;

const decoder = new TextDecoder();

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Parse the lines of `file` from byte `entry.offset` to the last complete line, appending usage records. */
function readFrom(file: string, entry: FileEntry): void {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    let pos = entry.offset;
    let carry: Uint8Array = new Uint8Array(0);
    while (pos < size) {
      const buf = new Uint8Array(Math.min(CHUNK, size - pos));
      const got = readSync(fd, buf, 0, buf.length, pos);
      if (got <= 0) break;
      pos += got;
      const data = carry.length ? concat(carry, buf.subarray(0, got)) : buf.subarray(0, got);
      const lastNl = data.lastIndexOf(0x0a);
      if (lastNl < 0) {
        carry = data.slice();
        continue;
      }
      for (const line of decoder.decode(data.subarray(0, lastNl)).split("\n")) parseLine(line, entry);
      carry = data.slice(lastNl + 1);
      // everything up to and including the last newline is consumed; the tail waits for more bytes
      entry.offset = pos - carry.length;
    }
    // A complete JSON last line without its newline is consumed too (a partial one waits for the next run).
    if (carry.length) {
      const tail = decoder.decode(carry);
      try {
        JSON.parse(tail);
        parseLine(tail, entry);
        entry.offset += carry.length;
      } catch {
        // still being written
      }
    }
    entry.size = size;
  } finally {
    closeSync(fd);
  }
}

export interface ClaudeRequest {
  /** `message.id`; null when the record has none. */
  id: string | null;
  ts: string | null;
  model: string | null;
  input: number;
  output: number;
  thinking: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
}

/** The request part of one transcript record; null for a record without usage. */
export function claudeRequest(rec: Record<string, unknown>): ClaudeRequest | null {
  if (rec.type !== "assistant") return null;
  const message = asRecord(rec.message);
  const u = asRecord(message?.usage);
  if (!message || !u) return null;
  const cacheWrite = n(u.cache_creation_input_tokens);
  return {
    id: asString(message.id) ?? null,
    ts: toIso(rec.timestamp) ?? null,
    model: asString(message.model) ?? null,
    input: n(u.input_tokens),
    output: n(u.output_tokens),
    thinking: n(asRecord(u.output_tokens_details)?.thinking_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    cacheWrite,
    cacheWrite1h: Math.min(cacheWrite, n(asRecord(u.cache_creation)?.ephemeral_1h_input_tokens)),
  };
}

function parseLine(line: string, entry: FileEntry): void {
  const assistant = line.includes('"assistant"');
  const wantMeta = (entry.cwd === null && line.includes('"cwd"')) || (entry.sessionId === null && line.includes('"sessionId"'));
  if (!assistant && !wantMeta) return;
  let rec: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    rec = parsed;
  } catch {
    return;
  }
  if (entry.cwd === null) entry.cwd = asString(rec.cwd) ?? null;
  if (entry.sessionId === null) entry.sessionId = asString(rec.sessionId) ?? null;
  if (rec.type !== "assistant") return;
  const message = asRecord(rec.message);
  if (!message || rec.isApiErrorMessage || rec.isMeta || message.error ||
    message.model === "<synthetic>" || message.stop_reason === "error") return;
  const counts = asRecord(message.usage);
  if (!counts) {
    const content = message.content;
    const hasContent = Array.isArray(content) ? content.length > 0 : !!asString(content);
    if (message.role !== "assistant" || !asString(message.id) || !asString(message.model) ||
      message.stop_reason === null ||
      (!message.stop_reason && !hasContent)) return;
  }
  const u = counts ?? {};
  const r = claudeRequest(rec); // null without usage: an unmetered response
  entry.recs.push([
    asString(message.id) ?? `#anon${entry.anon++}`,
    toIso(rec.timestamp) ?? null,
    asString(message.model) ?? null,
    r?.input ?? 0,
    r?.output ?? 0,
    r?.thinking ?? 0,
    r?.cacheRead ?? 0,
    r?.cacheWrite ?? 0,
    r?.cacheWrite1h ?? 0,
    [u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, asRecord(u.output_tokens_details)?.thinking_tokens].some(Number.isFinite),
    asString(message.id) ? null : contentEvidence(message.content) ?? null,
    typeof u.total_tokens === "number" ? u.total_tokens : null,
  ]);
}

/** A cached entry is reused only when the file grew (or kept its size) and its head and consumed tail are unchanged. */
function fileEntry(file: string, cache: ClaudeUsageCache | undefined): FileEntry {
  const fd = openSync(file, "r");
  let entry: FileEntry;
  try {
    const size = fstatSync(fd).size;
    const cached = cache?.get(file);
    const same = !!cached && canResume(fd, size, cached);
    entry = same
      ? { ...cached!, recs: [...cached!.recs] }
      : { size: 0, head: "", tail: "", offset: 0, sessionId: null, cwd: null, anon: 0, recs: [] };
    if (entry.offset < size) readFrom(file, entry);
    entry.head = headHash(fd, entry.size);
    entry.tail = tailHash(fd, entry.offset);
  } finally {
    closeSync(fd);
  }
  cache?.set(file, entry);
  return entry;
}

export function extractClaudeUsage(files: string[], ctx: ExtractCtx, cache?: ClaudeUsageCache): ExtractResult {
  const acc = new Acc(ctx);
  const keep = new Set<string>();
  for (const file of files) {
    if (!touchedSince(file, ctx.window.since)) continue;
    try {
      if (!existsSync(file)) throw new Error(`file not found: ${file}`);
      keep.add(file);
      const entry = fileEntry(file, cache);
      const sessionId = entry.sessionId ?? basename(file, ".jsonl");
      const identity = projectOf(entry.cwd);
      const byId = new Map<string, UsageEvent[]>();
      for (const [rid, ts, model, input, out, thinking, cr, cw, cw1h, known, evidence, total] of entry.recs) {
        const id = rid.startsWith("#anon") ? `${sessionId}${rid}` : rid;
        const ev: UsageEvent = {
          ...base(ctx, sessionId),
          requestId: id,
          granularity: "request",
          ts,
          model,
          ...identity,
          input,
          output: nonNeg(out - thinking),
          reasoning: thinking,
          cacheRead: cr,
          cacheWrite: cw,
          cacheWrite1h: cw1h,
          ...(known ? tokenFallback(total, input, Math.max(out, thinking), cr, cw) : tokenFallback(total)),
          ...(rid.startsWith("#anon") && { synthetic: true, copyId: evidence ?? undefined }),
        };
        const list = byId.get(id);
        if (list) list.push(ev);
        else byId.set(id, [ev]);
      }
      if (entry.anon) markCopies([...byId.values()].map(list => list[list.length - 1]));
      for (const list of byId.values()) {
        const winner = list.findLast(ev => !unknownTokens(ev)) ?? list[list.length - 1];
        for (const ev of list) if (ev !== winner) acc.superseded(ev);
        acc.push(winner);
      }
    } catch (error) {
      acc.fail(`${file}: ${(error as Error).message}`);
    }
  }
  cache?.flush(keep);
  return acc.result();
}
