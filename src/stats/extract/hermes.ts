/**
 * Plan Task 5 [U2]. hermes session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
 * Missing or locked DB -> [] plus one stderr line; never throws.
 */
import type { Database } from "bun:sqlite";
import type { AgentEntry } from "../../config/types";
import { activeDurationMs } from "../duration";
import { resolveProject } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { bump, groupTimes, tableColumns, toIso, withReadonlyDb } from "./common";

interface SessionRow {
  id: string;
  model: string | null;
  cwd: string | null;
  started_at: number | null;
  ended_at: number | null;
  last_activity_at: number | null;
  message_count: number | null;
  tool_call_count: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
}

/** Same extraction over an already-open handle (the adapter owns it). */
export function extractHermesStatsFromDb(db: Database, entry: AgentEntry): AdapterSessionStats[] {
  const sCols = tableColumns(db, "sessions");
  const pick = (c: string) => (sCols.has(c) ? c : `NULL AS ${c}`);
  const sessions = db
    .query<SessionRow, []>(
      `SELECT id, ${["model", "cwd", "started_at", "ended_at", "last_activity_at", "message_count", "tool_call_count", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"].map(pick).join(", ")} FROM sessions`,
    )
    .all();

  const mCols = tableColumns(db, "messages");
  const times = mCols.has("timestamp")
    ? groupTimes(
        db
          .query<{ session_id: string; timestamp: number }, []>("SELECT session_id, timestamp FROM messages ORDER BY session_id, timestamp")
          .all()
          .map((r) => ({ key: r.session_id, ts: r.timestamp })),
      )
    : new Map<string, string[]>();

  const toolsBySession = new Map<string, Record<string, number>>();
  if (mCols.has("tool_name")) {
    for (const r of db
      .query<{ session_id: string; tool_name: string; c: number }, []>(
        "SELECT session_id, tool_name, COUNT(*) AS c FROM messages WHERE tool_name IS NOT NULL AND tool_name != '' GROUP BY session_id, tool_name",
      )
      .all()) {
      const rec = toolsBySession.get(r.session_id) ?? {};
      bump(rec, r.tool_name, r.c);
      toolsBySession.set(r.session_id, rec);
    }
  }
  const haveToolSource = mCols.has("tool_name");

  return sessions.map((row): AdapterSessionStats => {
    const inTok = row.input_tokens ?? 0;
    const outTok = row.output_tokens ?? 0;
    // Recent rows hold 0 = "not recorded" when tools ran (G2).
    const unrecorded = inTok === 0 && outTok === 0 && (row.tool_call_count ?? 0) > 0;
    const sessionTimes = times.get(row.id) ?? [];
    // No per-message tool names stored: keep the stored call total under one generic key.
    const total = row.tool_call_count ?? 0;
    const tools = haveToolSource
      ? (toolsBySession.get(row.id) ?? {})
      : row.tool_call_count === null
        ? null
        : total > 0
          ? { tool_calls: total }
          : {};
    let mcp: Record<string, number> | null = null;
    if (tools) {
      mcp = {};
      for (const [name, count] of Object.entries(tools)) {
        const cls = classifyTool(name);
        if (cls.kind === "mcp") bump(mcp, cls.server, count);
      }
    }
    return {
      id: row.id,
      agent: "hermes",
      alias: entry.alias,
      project: resolveProject(row.cwd),
      model: row.model || null,
      started: toIso(row.started_at) ?? null,
      ended: toIso(row.ended_at ?? row.last_activity_at) ?? null,
      messages: row.message_count ?? null,
      activeMs: activeDurationMs(sessionTimes),
      tokens: unrecorded
        ? null
        : {
            total: inTok + outTok,
            in: row.input_tokens,
            out: row.output_tokens,
            cacheRead: row.cache_read_tokens,
            cacheWrite: row.cache_write_tokens,
          },
      tools,
      mcp,
      skills: null,
    };
  });
}

export function extractHermesStats(dbPath: string, entry: AgentEntry): AdapterSessionStats[] {
  return withReadonlyDb(dbPath, `hermes:${entry.alias}`, (db) => extractHermesStatsFromDb(db, entry));
}
