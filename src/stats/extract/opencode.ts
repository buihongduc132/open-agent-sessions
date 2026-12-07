/**
 * Plan Task 5 [U2]. opencode session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
 * Missing or locked DB -> [] plus one stderr line; never throws.
 */
import type { Database } from "bun:sqlite";
import type { AgentEntry } from "../../config/types";
import { activeDurationMs } from "../duration";
import { resolveProject } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { asRecord, asString, bump, groupTimes, tableColumns, toIso, withReadonlyDb } from "./common";

interface SessionRow {
  id: string;
  directory: string | null;
  model: string | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  time_created: number | null;
  time_updated: number | null;
}

/** session.model is a JSON object `{id, providerID}` or a plain string. */
function modelName(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed || null;
    const rec = asRecord(parsed);
    return asString(rec?.id) ?? asString(rec?.modelID) ?? null;
  } catch {
    return raw;
  }
}

/** Same extraction over an already-open handle (the adapter owns it). */
export function extractOpencodeStatsFromDb(db: Database, entry: AgentEntry): AdapterSessionStats[] {
  const sCols = tableColumns(db, "session");
  const pick = (c: string) => (sCols.has(c) ? c : `NULL AS ${c}`);
  const sessions = db
    .query<SessionRow, []>(
      `SELECT id, ${["directory", "model", "tokens_input", "tokens_output", "tokens_cache_read", "tokens_cache_write", "time_created", "time_updated"].map(pick).join(", ")} FROM session`,
    )
    .all();

  const counts = new Map<string, number>();
  const times = groupTimes(
    db
      .query<{ session_id: string; time_created: number }, []>(
        "SELECT session_id, time_created FROM message ORDER BY session_id, time_created",
      )
      .all()
      .map((r) => {
        counts.set(r.session_id, (counts.get(r.session_id) ?? 0) + 1);
        return { key: r.session_id, ts: r.time_created };
      }),
  );

  const toolsBySession = new Map<string, Record<string, number>>();
  for (const r of db
    .query<{ session_id: string; tool: string; c: number }, []>(
      "SELECT session_id, json_extract(data, '$.tool') AS tool, COUNT(*) AS c FROM part WHERE json_extract(data, '$.type') = 'tool' GROUP BY session_id, tool",
    )
    .all()) {
    if (!r.tool) continue;
    const rec = toolsBySession.get(r.session_id) ?? {};
    bump(rec, r.tool, r.c);
    toolsBySession.set(r.session_id, rec);
  }

  return sessions.map((row): AdapterSessionStats => {
    const tools = toolsBySession.get(row.id) ?? {};
    const mcp: Record<string, number> = {};
    for (const [name, count] of Object.entries(tools)) {
      const cls = classifyTool(name);
      if (cls.kind === "mcp") bump(mcp, cls.server, count);
    }
    const haveTokens = row.tokens_input !== null || row.tokens_output !== null;
    return {
      id: row.id,
      agent: "opencode",
      alias: entry.alias,
      project: resolveProject(row.directory),
      model: modelName(row.model),
      started: toIso(row.time_created) ?? null,
      ended: toIso(row.time_updated) ?? null,
      messages: counts.get(row.id) ?? 0,
      activeMs: activeDurationMs(times.get(row.id) ?? []),
      tokens: haveTokens
        ? {
            total: (row.tokens_input ?? 0) + (row.tokens_output ?? 0),
            in: row.tokens_input,
            out: row.tokens_output,
            cacheRead: row.tokens_cache_read,
            cacheWrite: row.tokens_cache_write,
          }
        : null,
      tools,
      mcp,
      skills: null,
    };
  });
}

export function extractOpencodeStats(dbPath: string, entry: AgentEntry): AdapterSessionStats[] {
  return withReadonlyDb(dbPath, `opencode:${entry.alias}`, (db) => extractOpencodeStatsFromDb(db, entry));
}
