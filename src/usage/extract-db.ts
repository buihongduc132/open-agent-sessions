/**
 * SQLite-backed usage extractors: codex threads + rollouts, opencode, hermes, zcode (plan R2, A1.2).
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { asRecord, asString, readJsonl, tableColumns, toIso } from "../stats/extract/common";
import { resolveProject } from "../stats/project";
import { Acc, add, base, measured, n, nonNeg, touchedSince, withDb, type ExtractCtx, type ExtractResult } from "./extract-core";
import type { UsageEvent } from "./types";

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

/** The two totals of a rollout `token_count` record (cumulative and of the last request); null for other records. */
export function tokenCount(rec: Record<string, unknown>): { total?: Record<string, unknown>; last?: Record<string, unknown> } | null {
  const payload = asRecord(rec.payload);
  if (payload?.type !== "token_count") return null;
  const info = asRecord(payload.info);
  return { total: asRecord(info?.total_token_usage), last: asRecord(info?.last_token_usage) };
}

/** Per-turn deltas of the cumulative `total_token_usage` in a rollout; null when it has no token_count record. */
function rolloutTurns(path: string): { ts: string | null; d: Record<(typeof USAGE_FIELDS)[number], number> }[] | null {
  const turns: { ts: string | null; d: Record<(typeof USAGE_FIELDS)[number], number> }[] = [];
  let prev: Record<string, number> = {};
  for (const rec of readJsonl(path)) {
    const total = tokenCount(rec)?.total;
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

