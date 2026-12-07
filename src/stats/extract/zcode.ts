/**
 * Plan Task 5 [U2]. zcode session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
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
  time_created: number | null;
  time_updated: number | null;
}

function modelOf(data: unknown): string | undefined {
  const d = asRecord(data);
  if (!d) return undefined;
  const model = asRecord(d.model);
  const selection = asRecord(d.modelSelection);
  return asString(model?.modelID) ?? asString(model?.modelId) ?? asString(selection?.modelId) ?? asString(d.modelID);
}

/** Same extraction over an already-open handle (the adapter owns it). */
export function extractZcodeStatsFromDb(db: Database, entry: AgentEntry): AdapterSessionStats[] {
  const sessions = db.query<SessionRow, []>("SELECT id, directory, time_created, time_updated FROM session").all();

  const counts = new Map<string, number>();
  const models = new Map<string, string>();
  const times = groupTimes(
    db
      .query<{ session_id: string; time_created: number; data: string }, []>(
        "SELECT session_id, time_created, data FROM message ORDER BY session_id, time_created, id",
      )
      .all()
      .map((r) => {
        counts.set(r.session_id, (counts.get(r.session_id) ?? 0) + 1);
        try {
          const m = modelOf(JSON.parse(r.data));
          if (m) models.set(r.session_id, m);
        } catch {
          // message without JSON data: no model
        }
        return { key: r.session_id, ts: r.time_created };
      }),
  );

  const toolsBySession = new Map<string, Record<string, number>>();
  if (tableColumns(db, "tool_usage").size > 0) {
    for (const r of db
      .query<{ session_id: string; tool_name: string; c: number }, []>(
        "SELECT session_id, tool_name, COUNT(*) AS c FROM tool_usage GROUP BY session_id, tool_name",
      )
      .all()) {
      const rec = toolsBySession.get(r.session_id) ?? {};
      bump(rec, r.tool_name, r.c);
      toolsBySession.set(r.session_id, rec);
    }
  }

  return sessions.map((row): AdapterSessionStats => {
    const tools = toolsBySession.get(row.id) ?? {};
    const mcp: Record<string, number> = {};
    for (const [name, count] of Object.entries(tools)) {
      const cls = classifyTool(name);
      if (cls.kind === "mcp") bump(mcp, cls.server, count);
    }
    return {
      id: row.id,
      agent: "zcode",
      alias: entry.alias,
      project: resolveProject(row.directory),
      model: models.get(row.id) ?? null,
      started: toIso(row.time_created) ?? null,
      ended: toIso(row.time_updated) ?? null,
      messages: counts.get(row.id) ?? 0,
      activeMs: activeDurationMs(times.get(row.id) ?? []),
      tokens: null,
      tools,
      mcp,
      skills: null,
    };
  });
}

export function extractZcodeStats(dbPath: string, entry: AgentEntry): AdapterSessionStats[] {
  return withReadonlyDb(dbPath, `zcode:${entry.alias}`, (db) => extractZcodeStatsFromDb(db, entry));
}
