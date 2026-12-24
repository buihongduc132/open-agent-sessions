/**
 * Per-agent usage extractors (plan R2, R5, R5b). Metadata only: no message text leaves this module.
 * Request-level events are window-filtered here (dropped amounts -> outOfWindow / undated);
 * session-level events are shipped unfiltered. Never throws: failures set `source.failed`.
 */
import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { basename } from "node:path";
import { asNumber, asRecord, asString, readJsonl, tableColumns, toIso } from "../stats/extract/common";
import { resolveProject } from "../stats/project";
import type { AdapterSessionStats } from "../stats/types";
import { eventTokens } from "./dedupe";
import type { Amount, SourceTotal, UsageEvent } from "./types";
import { inWindow } from "./window";

export interface ExtractCtx {
  host: string;
  agent: string;
  alias: string;
  window: { since: string; until: string };
}

export interface ExtractResult {
  events: UsageEvent[];
  source: SourceTotal;
  requestSessions: string[];
}

export const zero = (): Amount => ({ events: 0, tokens: 0, measuredUsd: 0 });

function add(a: Amount, ev: UsageEvent): void {
  a.events += 1;
  a.tokens += eventTokens(ev);
  a.measuredUsd += ev.measuredUsd ?? 0;
}

/** Accumulates events + source buckets for one store. */
export class Acc {
  readonly events: UsageEvent[] = [];
  readonly requestSessions = new Set<string>();
  readonly source: SourceTotal;
  constructor(private readonly ctx: ExtractCtx) {
    this.source = {
      host: ctx.host,
      source: `${ctx.agent}:${ctx.alias}`,
      raw: zero(),
      superseded: zero(),
      outOfWindow: zero(),
      undated: zero(),
      shipped: zero(),
      failed: null,
    };
  }

  /** A record replaced by a later one of the same id (counted raw + superseded, never shipped). */
  superseded(ev: UsageEvent): void {
    add(this.source.raw, ev);
    add(this.source.superseded, ev);
  }

  push(ev: UsageEvent): void {
    add(this.source.raw, ev);
    if (ev.granularity === "request") {
      this.requestSessions.add(`${ev.agent}|${ev.sessionId}`);
      if (ev.ts === null) return add(this.source.undated, ev);
      if (!inWindow(ev.ts, this.ctx.window)) return add(this.source.outOfWindow, ev);
    }
    add(this.source.shipped, ev);
    this.events.push(ev);
  }

  fail(message: string): void {
    const first = message.split("\n")[0];
    this.source.failed = this.source.failed ? `${this.source.failed}; ${first}` : first;
    process.stderr.write(`oas usage: ${this.source.source}: ${first}\n`);
  }

  result(): ExtractResult {
    return { events: this.events, source: this.source, requestSessions: [...this.requestSessions] };
  }
}

export function base(ctx: ExtractCtx, sessionId: string): Omit<UsageEvent, "requestId" | "granularity" | "ts"> {
  return {
    host: ctx.host,
    agent: ctx.agent,
    alias: ctx.alias,
    sessionId,
    provider: null,
    model: null,
    project: null,
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    cacheWrite1h: null,
    reasoning: null,
    totalOnly: null,
    measuredUsd: null,
  };
}

export const n = (v: unknown): number => asNumber(v) ?? 0;
export const nonNeg = (v: number): number => (v > 0 ? v : 0);
const measured = (v: unknown): number | null => {
  const x = asNumber(v);
  return x !== undefined && x > 0 ? x : null;
};

/** Files whose mtime is before `since` cannot hold in-window records: skipped (not read, not counted). */
export function touchedSince(path: string, since: string): boolean {
  try {
    return statSync(path).mtimeMs >= Date.parse(since);
  } catch {
    return true; // let the reader report the error
  }
}

// ---------------------------------------------------------------- claude
// See ./claude.ts (incremental append-only reader + cache).

// ---------------------------------------------------------------- codex

interface CodexThread {
  id: string;
  cwd: string | null;
  model: string | null;
  tokens_used: number | null;
  created_at: number | null;
  updated_at: number | null;
  rollout_path: string | null;
}

const USAGE_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens"] as const;

/** Per-turn deltas of the cumulative `total_token_usage` in a rollout; null when it has no token_count record. */
function rolloutTurns(path: string): { ts: string | null; d: Record<(typeof USAGE_FIELDS)[number], number> }[] | null {
  const turns: { ts: string | null; d: Record<(typeof USAGE_FIELDS)[number], number> }[] = [];
  let prev: Record<string, number> = {};
  for (const rec of readJsonl(path)) {
    const payload = asRecord(rec.payload);
    if (payload?.type !== "token_count") continue;
    const total = asRecord(asRecord(payload.info)?.total_token_usage);
    if (!total) continue;
    const cur: Record<string, number> = {};
    const d = {} as Record<(typeof USAGE_FIELDS)[number], number>;
    let any = false;
    for (const f of USAGE_FIELDS) {
      cur[f] = n(total[f]);
      d[f] = nonNeg(cur[f] - (prev[f] ?? 0));
      if (d[f]) any = true;
    }
    prev = cur;
    if (any) turns.push({ ts: toIso(rec.timestamp) ?? null, d });
  }
  return turns.length || Object.keys(prev).length ? turns : null;
}

export function extractCodexUsage(dbPath: string, ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  let threads: CodexThread[];
  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    threads = db
      .query<CodexThread, []>("SELECT id, cwd, model, tokens_used, created_at, updated_at, rollout_path FROM threads")
      .all();
  } catch (error) {
    acc.fail(`${dbPath}: ${(error as Error).message}`);
    return acc.result();
  } finally {
    db?.close();
  }
  for (const t of threads) {
    const project = resolveProject(t.cwd);
    const model = t.model || null;
    const updatedIso = toIso(t.updated_at) ?? toIso(t.created_at) ?? null;
    let turns: ReturnType<typeof rolloutTurns> = null;
    if (t.rollout_path && existsSync(t.rollout_path)) {
      if (!touchedSince(t.rollout_path, ctx.window.since)) {
        // Old rollout: every turn predates the window. Counted as one out-of-window request record, not read.
        const ev: UsageEvent = { ...base(ctx, t.id), requestId: `${t.id}#old`, granularity: "request", ts: updatedIso, model, project, totalOnly: t.tokens_used ?? 0 };
        acc.requestSessions.add(`${ctx.agent}|${t.id}`);
        add(acc.source.raw, ev);
        add(acc.source.outOfWindow, ev);
        continue;
      }
      try {
        turns = rolloutTurns(t.rollout_path);
      } catch (error) {
        acc.fail(`${t.rollout_path}: ${(error as Error).message}`);
      }
    }
    if (turns) {
      turns.forEach((turn, i) => {
        acc.push({
          ...base(ctx, t.id),
          requestId: `${t.id}#${i + 1}`,
          granularity: "request",
          ts: turn.ts,
          model,
          project,
          input: nonNeg(turn.d.input_tokens - turn.d.cached_input_tokens),
          cacheRead: turn.d.cached_input_tokens,
          cacheWrite: turn.d.cache_write_input_tokens,
          cacheWrite1h: 0,
          output: nonNeg(turn.d.output_tokens - turn.d.reasoning_output_tokens),
          reasoning: turn.d.reasoning_output_tokens,
        });
      });
      acc.requestSessions.add(`${ctx.agent}|${t.id}`);
      continue;
    }
    acc.push({
      ...base(ctx, t.id),
      requestId: null,
      granularity: "session",
      ts: updatedIso,
      model,
      project,
      totalOnly: t.tokens_used ?? 0,
    });
  }
  return acc.result();
}

// ---------------------------------------------------------------- opencode

export function extractOpencodeUsage(dbPath: string, ctx: ExtractCtx): ExtractResult {
  return withDb(dbPath, ctx, extractOpencodeUsageFromDb);
}

/** Open `dbPath` read-only, run `fn`, always close; open failure -> failed source. */
function withDb(dbPath: string, ctx: ExtractCtx, fn: (db: Database, ctx: ExtractCtx, label: string) => ExtractResult): ExtractResult {
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (error) {
    const acc = new Acc(ctx);
    acc.fail(`${dbPath}: ${(error as Error).message}`);
    return acc.result();
  }
  try {
    return fn(db, ctx, dbPath);
  } finally {
    db.close();
  }
}

/** Same over an already-open handle (the opencode adapter owns it). */
export function extractOpencodeUsageFromDb(db: Database, ctx: ExtractCtx, label = "opencode db"): ExtractResult {
  const acc = new Acc(ctx);
  try {
    const sCols = tableColumns(db, "session");
    const dirs = new Map<string, string | null>();
    if (sCols.has("directory")) {
      for (const r of db.query<{ id: string; directory: string | null }, []>("SELECT id, directory FROM session").all()) {
        dirs.set(r.id, r.directory);
      }
    }
    const rows = db
      .query<{ id: string; session_id: string; time_created: number | null; data: string }, []>(
        "SELECT id, session_id, time_created, data FROM message WHERE json_extract(data, '$.role') = 'assistant' ORDER BY time_created, id",
      )
      .all();
    for (const r of rows) {
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(r.data);
      } catch {
        continue;
      }
      const tokens = asRecord(d.tokens);
      if (!tokens) continue;
      const cache = asRecord(tokens.cache);
      acc.push({
        ...base(ctx, r.session_id),
        requestId: r.id,
        granularity: "request",
        ts: toIso(asRecord(d.time)?.created) ?? toIso(r.time_created) ?? null,
        provider: asString(d.providerID) ?? null,
        model: asString(d.modelID) ?? null,
        project: resolveProject(dirs.get(r.session_id) ?? null),
        input: n(tokens.input),
        output: n(tokens.output),
        reasoning: n(tokens.reasoning),
        cacheRead: n(cache?.read),
        cacheWrite: n(cache?.write),
        cacheWrite1h: 0,
        measuredUsd: measured(d.cost),
      });
    }
  } catch (error) {
    acc.fail(`${label}: ${(error as Error).message}`);
  }
  return acc.result();
}

// ---------------------------------------------------------------- pi

export function extractPiUsage(files: string[], ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  for (const file of files) {
    if (!touchedSince(file, ctx.window.since)) continue;
    try {
      if (!existsSync(file)) throw new Error(`file not found: ${file}`);
      let sessionId = basename(file, ".jsonl");
      let cwd: string | undefined;
      const pending: { ev: UsageEvent; responseId: string | undefined; entryId: string }[] = [];
      for (const rec of readJsonl(file)) {
        if (rec.type === "session") {
          sessionId = asString(rec.id) ?? sessionId;
          cwd = asString(rec.cwd) ?? cwd;
          continue;
        }
        if (rec.type !== "message") continue;
        const message = asRecord(rec.message);
        if (!message || message.role !== "assistant") continue;
        const usage = asRecord(message.usage);
        if (!usage) continue;
        pending.push({ responseId: asString(message.responseId), entryId: asString(rec.id) ?? `line${pending.length}`, ev: {
          ...base(ctx, sessionId),
          requestId: null,
          granularity: "request",
          ts: toIso(rec.timestamp) ?? toIso(message.timestamp) ?? null,
          provider: asString(message.provider) ?? null,
          model: asString(message.model) ?? null,
          input: n(usage.input),
          output: n(usage.output),
          cacheRead: n(usage.cacheRead),
          cacheWrite: n(usage.cacheWrite),
          cacheWrite1h: 0,
          reasoning: 0,
          measuredUsd: measured(asRecord(usage.cost)?.total),
        } });
      }
      const project = resolveProject(cwd);
      // responseId is provider-global; an entry id is unique only inside one session file.
      for (const p of pending) acc.push({ ...p.ev, sessionId, project, requestId: p.responseId ?? `${sessionId}#${p.entryId}` });
    } catch (error) {
      acc.fail(`${file}: ${(error as Error).message}`);
    }
  }
  return acc.result();
}

// ---------------------------------------------------------------- hermes

interface HermesRow {
  id: string;
  model: string | null;
  cwd: string | null;
  started_at: number | null;
  ended_at: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  reasoning_tokens: number | null;
  billing_provider: string | null;
  actual_cost_usd: number | null;
}

/** Session-level: hermes output includes reasoning, so output = output_tokens - reasoning_tokens (>= 0). */
export function extractHermesUsage(dbPath: string, ctx: ExtractCtx): ExtractResult {
  return withDb(dbPath, ctx, extractHermesUsageFromDb);
}

/** Same over an already-open handle (the hermes adapter owns it). */
export function extractHermesUsageFromDb(db: Database, ctx: ExtractCtx, label = "hermes db"): ExtractResult {
  const acc = new Acc(ctx);
  try {
    const cols = tableColumns(db, "sessions");
    const pick = (c: string) => (cols.has(c) ? c : `NULL AS ${c}`);
    const fields = ["model", "cwd", "started_at", "ended_at", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "billing_provider", "actual_cost_usd"];
    const rows = db.query<HermesRow, []>(`SELECT id, ${fields.map(pick).join(", ")} FROM sessions`).all();
    for (const r of rows) {
      const reasoning = n(r.reasoning_tokens);
      acc.push({
        ...base(ctx, r.id),
        requestId: null,
        granularity: "session",
        ts: toIso(r.ended_at) ?? toIso(r.started_at) ?? null,
        provider: r.billing_provider || null,
        model: r.model || null,
        project: resolveProject(r.cwd),
        input: n(r.input_tokens),
        output: nonNeg(n(r.output_tokens) - reasoning),
        reasoning,
        cacheRead: n(r.cache_read_tokens),
        cacheWrite: n(r.cache_write_tokens),
        cacheWrite1h: 0,
        measuredUsd: measured(r.actual_cost_usd),
      });
    }
  } catch (error) {
    acc.fail(`${label}: ${(error as Error).message}`);
  }
  return acc.result();
}

// ---------------------------------------------------------------- zcode

interface ZcodeUsageRow {
  id: string;
  session_id: string;
  provider_id: string | null;
  model_id: string | null;
  started_at: number | null;
  completed_at: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
}

/** `account:zai-individual-coding-plan` -> `zai`; plain ids keep their first `-` token. */
function zcodeProvider(raw: string | null): string | null {
  if (!raw) return null;
  const name = raw.replace(/^account:/, "");
  return name.split("-")[0] || null;
}

export function extractZcodeUsage(dbPath: string, ctx: ExtractCtx): ExtractResult {
  return withDb(dbPath, ctx, extractZcodeUsageFromDb);
}

/** One request-level event per `model_usage` row (input and output include cache and reasoning there). */
export function extractZcodeUsageFromDb(db: Database, ctx: ExtractCtx, label = "zcode db"): ExtractResult {
  const acc = new Acc(ctx);
  try {
    const dirs = new Map<string, string | null>();
    if (tableColumns(db, "session").has("directory")) {
      for (const r of db.query<{ id: string; directory: string | null }, []>("SELECT id, directory FROM session").all()) dirs.set(r.id, r.directory);
    }
    const rows = db
      .query<ZcodeUsageRow, []>(
        "SELECT id, session_id, provider_id, model_id, started_at, completed_at, input_tokens, output_tokens, reasoning_tokens," +
          " cache_creation_input_tokens, cache_read_input_tokens FROM model_usage ORDER BY started_at, id",
      )
      .all();
    for (const r of rows) {
      const cr = n(r.cache_read_input_tokens);
      const cw = n(r.cache_creation_input_tokens);
      const reasoning = n(r.reasoning_tokens);
      acc.push({
        ...base(ctx, r.session_id),
        requestId: r.id,
        granularity: "request",
        ts: toIso(r.completed_at) ?? toIso(r.started_at) ?? null,
        provider: zcodeProvider(r.provider_id),
        model: r.model_id || null,
        project: resolveProject(dirs.get(r.session_id) ?? null),
        input: nonNeg(n(r.input_tokens) - cr - cw),
        output: nonNeg(n(r.output_tokens) - reasoning),
        reasoning,
        cacheRead: cr,
        cacheWrite: cw,
        cacheWrite1h: 0,
      });
    }
  } catch (error) {
    acc.fail(`${label}: ${(error as Error).message}`);
  }
  return acc.result();
}

// ---------------------------------------------------------------- fallback

/** Session-level events from `oas stats` rows (agents without getUsage). totalOnly only when no token kinds. */
export function statsRowsToUsage(rows: AdapterSessionStats[], ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  for (const row of rows) {
    const t = row.tokens;
    const kinds = !!t && [t.in, t.out, t.cacheRead, t.cacheWrite].some((v) => v !== null && v !== undefined);
    acc.push({
      ...base(ctx, row.id),
      requestId: null,
      granularity: "session",
      ts: row.ended ?? row.started ?? null,
      model: row.model,
      project: row.project,
      input: kinds ? (t!.in ?? 0) : null,
      output: kinds ? (t!.out ?? 0) : null,
      cacheRead: kinds ? (t!.cacheRead ?? 0) : null,
      cacheWrite: kinds ? (t!.cacheWrite ?? 0) : null,
      cacheWrite1h: kinds ? 0 : null,
      reasoning: kinds ? 0 : null,
      totalOnly: kinds ? null : (t?.total ?? 0),
    });
  }
  return acc.result();
}

export { claudeUsageCache, claudeUsageCachePath, extractClaudeUsage, type ClaudeUsageCache } from "./claude";
