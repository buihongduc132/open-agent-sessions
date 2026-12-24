/**
 * Shared fixtures for the `oas usage` RED tests. No tests here.
 * Modules under test are loaded lazily (`load`) so that each test fails on its own while src/usage is missing.
 * PriceTable is assumed to have the shape of vendor/prices.json: Record<model, LiteLLM cost keys>.
 */
import { Database } from "bun:sqlite";
import { spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Amount, SourceTotal, UsageEvent, UsagePayload } from "../../src/usage/types";

export const load = (rel: string): Promise<any> => import(`../../src/${rel}`);

export const WINDOW = { since: "2026-12-01T00:00:00.000Z", until: "2026-12-31T00:00:00.000Z" };
export const IN = "2026-12-20T10:00:00.000Z";
export const IN_S = Date.parse(IN) / 1000;
export const OUT = "2026-11-01T10:00:00.000Z";
export const OUT_S = Date.parse(OUT) / 1000;

export const PROMPT = "PROMPT-TEXT-7f3a";
export const SECRET = "sk-SECRET-9c1d";
const LEAK = `${PROMPT} ${SECRET}`;

export const PRICES = {
  "claude-test": {
    input_cost_per_token: 0.000002,
    output_cost_per_token: 0.00001,
    cache_read_input_token_cost: 0.0000002,
    cache_creation_input_token_cost: 0.0000025,
    cache_creation_input_token_cost_above_1hr: 0.000004,
  },
  "claude-no1h": {
    input_cost_per_token: 0.000002,
    output_cost_per_token: 0.00001,
    cache_read_input_token_cost: 0.0000002,
    cache_creation_input_token_cost: 0.0000025,
  },
  "gpt-test": {
    input_cost_per_token: 0.000001,
    output_cost_per_token: 0.000008,
    cache_read_input_token_cost: 0.0000001,
    cache_creation_input_token_cost: 0.000001,
  },
};

export function tmp(): { root: string; done: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oas-usage-")));
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

export function writeText(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

export const writeJsonl = (path: string, records: unknown[]): string =>
  writeText(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

export const ctx = (agent: string, alias = "main", host = "main2") => ({ host, agent, alias, window: WINDOW });

/** Sum of every token kind of one event. */
export const tokensOf = (e: UsageEvent): number =>
  (e.input ?? 0) + (e.output ?? 0) + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0) + (e.reasoning ?? 0) + (e.totalOnly ?? 0);

export const amt = (events: number, tokens: number, measuredUsd = 0): Amount => ({ events, tokens, measuredUsd });

export function expectAmount(expect: any, got: Amount, want: Amount): void {
  expect(got.events).toBe(want.events);
  expect(got.tokens).toBe(want.tokens);
  expect(got.measuredUsd).toBeCloseTo(want.measuredUsd, 9);
}

export function captureStderr(): { lines: string[]; stop: () => void } {
  const lines: string[] = [];
  const w = spyOn(process.stderr, "write").mockImplementation(((s: string | Uint8Array) => {
    lines.push(String(s));
    return true;
  }) as never);
  const push = ((...a: unknown[]) => void lines.push(a.map(String).join(" "))) as never;
  const e = spyOn(console, "error").mockImplementation(push);
  const n = spyOn(console, "warn").mockImplementation(push);
  return { lines, stop: () => [w, e, n].forEach((s) => s.mockRestore()) };
}

export function ev(over: Partial<UsageEvent> = {}): UsageEvent {
  return {
    host: "main2", agent: "claude", alias: "main", sessionId: "s1", requestId: "r1", granularity: "request",
    ts: IN, provider: null, model: "claude-test", project: "proj-alpha",
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0, totalOnly: null, measuredUsd: null,
    ...over,
  };
}

export function src(host: string, source: string, over: Partial<SourceTotal> = {}): SourceTotal {
  return {
    host, source, raw: amt(0, 0), superseded: amt(0, 0), outOfWindow: amt(0, 0), undated: amt(0, 0),
    shipped: amt(0, 0), failed: null, ...over,
  };
}

export function payload(host: string, over: Partial<UsagePayload> = {}): UsagePayload {
  return { host, window: WINDOW, events: [], links: [], ledgerFiles: 0, quota: null, sources: [], requestSessions: [], ...over };
}

// ------------------------------------------------------------------ claude
export interface ClaudeMsg {
  id: string;
  session: string;
  ts?: string | null;
  cwd?: string;
  model?: string;
  input: number;
  output: number;
  thinking?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cw1h?: number;
}

export function claudeRec(m: ClaudeMsg): Record<string, unknown> {
  const cw = m.cacheWrite ?? 0;
  const cw1h = m.cw1h ?? 0;
  return {
    type: "assistant",
    ...(m.ts === null ? {} : { timestamp: m.ts ?? IN }),
    cwd: m.cwd ?? "/nonexistent-oas/proj-alpha",
    sessionId: m.session,
    message: {
      id: m.id,
      role: "assistant",
      model: m.model ?? "claude-test",
      content: [{ type: "text", text: LEAK }],
      usage: {
        input_tokens: m.input,
        output_tokens: m.output,
        cache_read_input_tokens: m.cacheRead ?? 0,
        cache_creation_input_tokens: cw,
        cache_creation: { ephemeral_1h_input_tokens: cw1h, ephemeral_5m_input_tokens: cw - cw1h },
        output_tokens_details: { thinking_tokens: m.thinking ?? 0 },
      },
    },
  };
}

/**
 * Session with a 3-record stream (msg_1) and a single record (msg_2). Tokens (in+out+cr+cw+reasoning):
 *   msg_1 rec1 = 100+10+1000+200+0       = 1310   (superseded)
 *   msg_1 rec2 = 100+(20-5)+1000+200+5   = 1320   (superseded)
 *   msg_1 rec3 = 100+(50-20)+1000+200+20 = 1350   (kept)
 *   msg_2      = 10+40                   = 50
 *   raw 4 events / 4030; superseded 2 / 2630; shipped 2 / 1400
 */
export function claudeStreamRecords(session = "sess-c1"): Record<string, unknown>[] {
  const base = { id: "msg_1", session, input: 100, cacheRead: 1000, cacheWrite: 200, cw1h: 50 };
  return [
    { type: "user", timestamp: IN, sessionId: session, message: { role: "user", content: LEAK } },
    claudeRec({ ...base, output: 10, thinking: 0 }),
    claudeRec({ ...base, output: 20, thinking: 5 }),
    claudeRec({ ...base, output: 50, thinking: 20 }),
    claudeRec({ id: "msg_2", session, input: 10, output: 40 }),
  ];
}

// ------------------------------------------------------------------ codex
export interface CodexCum {
  ts: string;
  input: number;
  cached: number;
  cacheWrite?: number;
  output: number;
  reasoning: number;
}

export function codexRollout(path: string, turns: CodexCum[]): string {
  return writeJsonl(path, [
    { timestamp: turns[0]?.ts ?? IN, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: LEAK }] } },
    ...turns.map((t) => ({
      timestamp: t.ts,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: t.input,
            cached_input_tokens: t.cached,
            cache_write_input_tokens: t.cacheWrite ?? 0,
            output_tokens: t.output,
            reasoning_output_tokens: t.reasoning,
            total_tokens: t.input + t.output,
          },
        },
      },
    })),
  ]);
}

export interface CodexThread {
  id: string;
  tokens: number;
  updated: number;
  rollout?: string;
  cwd?: string;
  model?: string;
}

export function codexDb(path: string, threads: CodexThread[]): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL, tokens_used INTEGER NOT NULL DEFAULT 0, model TEXT)`);
  for (const t of threads) {
    db.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      t.id, t.rollout ?? join(dirname(path), `no-such-${t.id}.jsonl`), t.updated - 60, t.updated,
      t.cwd ?? "/nonexistent-oas/proj-codex", LEAK, t.tokens, t.model ?? "gpt-test",
    ]);
  }
  db.close();
  return path;
}

// ------------------------------------------------------------------ opencode
export interface OpencodeMsg {
  id: string;
  ts?: string;
  role?: string;
  input?: number;
  output?: number;
  reasoning?: number;
  read?: number;
  write?: number;
  cost?: number;
  provider?: string;
  model?: string;
}

export function opencodeDb(path: string, session: string, msgs: OpencodeMsg[], directory = "/nonexistent-oas/proj-beta"): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER)`);
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)`);
  db.run("INSERT INTO session VALUES (?, ?, ?, NULL, ?, ?)", [session, directory, LEAK, Date.parse(IN), Date.parse(IN)]);
  for (const m of msgs) {
    const assistant = (m.role ?? "assistant") === "assistant";
    const data = assistant
      ? {
          role: "assistant",
          tokens: { input: m.input ?? 0, output: m.output ?? 0, reasoning: m.reasoning ?? 0, cache: { read: m.read ?? 0, write: m.write ?? 0 } },
          cost: m.cost ?? 0,
          providerID: m.provider ?? "anthropic",
          modelID: m.model ?? "claude-test",
          summary: LEAK,
        }
      : { role: m.role, summary: LEAK };
    db.run("INSERT INTO message VALUES (?, ?, ?, ?)", [m.id, session, Date.parse(m.ts ?? IN), JSON.stringify(data)]);
  }
  db.close();
  return path;
}

// ------------------------------------------------------------------ pi
export interface PiMsg {
  id: string;
  responseId?: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number;
}

export function piFile(path: string, session: string, msgs: PiMsg[]): string {
  return writeJsonl(path, [
    { type: "session", id: session, cwd: "/nonexistent-oas/proj-gamma", timestamp: IN },
    { type: "message", id: `${session}-u`, timestamp: IN, message: { role: "user", content: [{ type: "text", text: LEAK }] } },
    ...msgs.map((m) => ({
      type: "message",
      id: m.id,
      timestamp: IN,
      message: {
        role: "assistant",
        provider: "openai",
        model: "gpt-test",
        ...(m.responseId ? { responseId: m.responseId } : {}),
        content: [{ type: "text", text: LEAK }],
        usage: {
          input: m.input,
          output: m.output,
          cacheRead: m.cacheRead ?? 0,
          cacheWrite: m.cacheWrite ?? 0,
          totalTokens: m.input + m.output + (m.cacheRead ?? 0) + (m.cacheWrite ?? 0),
          cost: { total: m.cost ?? 0 },
        },
      },
    })),
  ]);
}

// ------------------------------------------------------------------ hermes
export interface HermesRow {
  id: string;
  started: number;
  ended?: number | null;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  cost?: number | null;
}

export function hermesDb(path: string, rows: HermesRow[]): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, cwd TEXT, started_at REAL, ended_at REAL,
    input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
    reasoning_tokens INTEGER, billing_provider TEXT, actual_cost_usd REAL)`);
  for (const r of rows) {
    db.run("INSERT INTO sessions VALUES (?, ?, 'gpt-test', '/nonexistent-oas/proj-delta', ?, ?, ?, ?, ?, ?, ?, 'openai', ?)", [
      r.id, LEAK, r.started, r.ended === undefined ? r.started + 60 : r.ended, r.input, r.output,
      r.cacheRead ?? 0, r.cacheWrite ?? 0, r.reasoning ?? 0, r.cost ?? null,
    ]);
  }
  db.close();
  return path;
}

// ------------------------------------------------------------------ ledger / board / quota
export function ledger(stateDir: string, app: string, rows: [string, string, string][]): void {
  const path = join(stateDir, app, "ledger.sqlite3");
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec("CREATE TABLE turns (session_id TEXT, channel TEXT, thread_ts TEXT)");
  for (const r of rows) db.run("INSERT INTO turns VALUES (?, ?, ?)", r);
  db.close();
}

export const BOARD = {
  capturedAt: "2026-12-24T01:00:00.000Z",
  url: "https://board.invalid/api/snapshot",
  threads: { "C1:111.1": { ticket: "BHD-7", topics: ["topic:zeta", "topic:alpha"] } },
};

const RESET_5H = "2026-12-24T06:00:00.000Z";
const RESET_7D = "2026-12-29T00:00:00.000Z";
export const QUOTA_AT = "2026-12-24T01:55:00.000Z";

const pool = (name: string, source: string, group: string | null, ref: string, w: "5h" | "7d", left: number, stale = false) => ({
  name, src: source, group, ref, w, left, reset: w === "5h" ? RESET_5H : RESET_7D, observedAt: QUOTA_AT, stale,
  pairedWindow: w === "5h" ? "7d" : "5h", pairedLeft: 11, pairedReset: w === "5h" ? RESET_7D : RESET_5H,
});

/** 4 pool rows, one an exact repeat -> 3 windows by (src, group, ref, w). */
export function quotaFile(path: string): string {
  return writeText(
    path,
    JSON.stringify({
      at: QUOTA_AT,
      unavailable: { Gemini: 18 },
      pools: [
        pool("Claude", "claude-cli", null, "acct-1", "5h", 40),
        pool("Claude", "claude-cli", null, "acct-1", "7d", 70),
        pool("Claude", "claude-cli", null, "acct-1", "5h", 40),
        pool("Gemini", "agy", "pro", "acct-2", "5h", 0, true),
      ],
    }),
  );
}
export { RESET_5H, RESET_7D };

// ------------------------------------------------------------------ zcode
export interface ZcodeRow {
  id: string;
  session: string;
  /** ms epoch */
  started: number;
  completed: number | null;
  input: number;
  output: number;
  reasoning?: number;
  cacheWrite?: number;
  cacheRead?: number;
  provider?: string;
  model?: string;
}

/** `message` / `part` stay empty; they exist so createZcodeAdapter accepts the schema. */
export function zcodeDb(path: string, rows: ZcodeRow[], directory = "/nonexistent-oas/proj-zeta"): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER,
    time_archived INTEGER, task_type TEXT, parent_id TEXT)`);
  db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)");
  db.exec("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
  db.exec(`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, provider_id TEXT, model_id TEXT, started_at INTEGER,
    completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, error_message TEXT)`);
  for (const id of new Set(rows.map((r) => r.session))) {
    db.run("INSERT INTO session VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)", [id, directory, LEAK, Date.parse(IN), Date.parse(IN)]);
  }
  for (const r of rows) {
    db.run("INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      r.id, r.session, r.provider ?? "account:zai-individual-coding-plan", r.model ?? "glm-test", r.started, r.completed,
      r.input, r.output, r.reasoning ?? 0, r.cacheWrite ?? 0, r.cacheRead ?? 0, LEAK,
    ]);
  }
  db.close();
  return path;
}

// ------------------------------------------------------------------ antigravity
/** Set a file's mtime (extractors skip files last written before `since`). */
export function touch(path: string, iso = IN): string {
  utimesSync(path, new Date(iso), new Date(iso));
  return path;
}

export interface AgyStep {
  step: number; ts?: string; model?: string;
  input: number; output: number; cacheRead?: number; cacheWrite?: number;
}

/** A token-bearing transcript line, shaped like a real agy PLANNER_RESPONSE (counters are top level). */
export function agyStep(s: AgyStep): Record<string, unknown> {
  return {
    step_index: s.step,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: s.ts ?? IN,
    ...(s.model ? { model: s.model } : {}),
    input_tokens: s.input,
    output_tokens: s.output,
    ...(s.cacheRead === undefined ? {} : { cache_read_tokens: s.cacheRead }),
    ...(s.cacheWrite === undefined ? {} : { cache_write_tokens: s.cacheWrite }),
    content: LEAK,
    thinking: LEAK,
    tool_calls: [{ name: "run_command", args: { CommandLine: LEAK } }],
  };
}

/** A transcript line without counters. */
export const agyOther = (step: number, type = "USER_INPUT"): Record<string, unknown> =>
  ({ step_index: step, source: "USER_EXPLICIT", type, status: "DONE", created_at: IN, content: LEAK });

/** `<root>/brain/<sid>/.system_generated/logs/<name>`, mtime inside WINDOW. */
export function agyTranscript(root: string, sid: string, records: unknown[], name = "transcript_full.jsonl"): string {
  return touch(writeJsonl(join(root, "brain", sid, ".system_generated", "logs", name), records));
}

/** `<root>/conversation_summaries.db`; `workspace_uris` is a JSON array of file URIs, as agy writes it. */
export function agySummariesDb(root: string, rows: [string, string[]][]): string {
  const path = join(root, "conversation_summaries.db");
  mkdirSync(root, { recursive: true });
  const db = new Database(path);
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, workspace_uris TEXT NOT NULL)");
  for (const [id, uris] of rows) db.run("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)", [id, LEAK, LEAK, JSON.stringify(uris)]);
  db.close();
  return path;
}

// ------------------------------------------------------------------ gemini
export interface GeminiMsg {
  id?: string; ts?: string;
  type?: "user" | "gemini";
  model?: string;
  tokens?: { input: number; output: number; cached: number; thoughts: number; tool: number };
}

export function geminiMsg(m: GeminiMsg): Record<string, unknown> {
  const t = m.tokens;
  return {
    ...(m.id ? { id: m.id } : {}),
    timestamp: m.ts ?? IN,
    type: m.type ?? "gemini",
    ...(m.model ? { model: m.model } : {}),
    content: LEAK,
    thoughts: [{ subject: LEAK, description: LEAK, timestamp: m.ts ?? IN }],
    ...(t ? { tokens: { ...t, total: t.input + t.output + t.thoughts + t.tool } } : {}),
  };
}

/** `<root>/<project>/chats/<name>.json`: one document holding `messages`. */
export function geminiJson(root: string, project: string, session: string, msgs: GeminiMsg[]): string {
  const doc = { sessionId: session, startTime: IN, lastUpdated: IN, messages: msgs.map(geminiMsg) };
  return touch(writeText(join(root, project, "chats", `session-${session}.json`), JSON.stringify(doc, null, 2)));
}

/** `<root>/<project>/chats/<name>.jsonl`: header line, `$set` update line, then one line per message. */
export function geminiJsonl(root: string, project: string, session: string, msgs: GeminiMsg[]): string {
  return touch(writeJsonl(join(root, project, "chats", `session-${session}.jsonl`), [
    { sessionId: session, startTime: IN, lastUpdated: IN },
    { $set: { lastUpdated: IN } },
    ...msgs.map(geminiMsg),
  ]));
}
