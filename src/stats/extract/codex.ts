/**
 * Plan Task 5 [U2]. codex session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
 * Missing or locked DB -> [] plus one stderr line; never throws.
 */
import { existsSync } from "node:fs";
import type { AgentEntry } from "../../config/types";
import { resolveProject } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { asRecord, asString, bump, emptyTokens, readJsonl, toIso, warn, withReadonlyDb } from "./common";

interface ThreadRow {
  id: string;
  cwd: string | null;
  model: string | null;
  tokens_used: number | null;
  created_at: number | null;
  updated_at: number | null;
  rollout_path: string | null;
}

interface RolloutTools {
  tools: Record<string, number>;
  mcp: Record<string, number>;
}

function readRolloutTools(path: string): RolloutTools | null {
  if (!existsSync(path)) return null;
  const tools: Record<string, number> = {};
  const mcp: Record<string, number> = {};
  try {
    for (const rec of readJsonl(path)) {
      const payload = asRecord(rec.payload);
      if (!payload) continue;
      const kind = payload.type;
      let name: string | undefined;
      if (kind === "function_call" || kind === "custom_tool_call") name = asString(payload.name);
      else if (kind === "local_shell_call") name = "shell";
      if (!name) continue;
      bump(tools, name);
      const cls = classifyTool(name);
      if (cls.kind === "mcp") bump(mcp, cls.server);
    }
  } catch (error) {
    warn(`codex: rollout not read ${path} (${(error as Error).message})`);
    return null;
  }
  return { tools, mcp };
}

/** opts.rolloutTools default false (tools/mcp/skills null) until the T5 benchmark passes (A1). */
export function extractCodexStats(dbPath: string, entry: AgentEntry, opts: { rolloutTools?: boolean } = {}): AdapterSessionStats[] {
  return withReadonlyDb(dbPath, `codex:${entry.alias}`, (db) => {
    const rows = db
      .query<ThreadRow, []>("SELECT id, cwd, model, tokens_used, created_at, updated_at, rollout_path FROM threads")
      .all();
    return rows.map((row): AdapterSessionStats => {
      const tokens = emptyTokens();
      tokens.total = typeof row.tokens_used === "number" ? row.tokens_used : null;
      const rollout = opts.rolloutTools && row.rollout_path ? readRolloutTools(row.rollout_path) : null;
      return {
        id: row.id,
        agent: "codex",
        alias: entry.alias,
        project: resolveProject(row.cwd),
        model: row.model || null,
        started: toIso(row.created_at) ?? null,
        ended: toIso(row.updated_at) ?? null,
        messages: null,
        activeMs: null,
        tokens: tokens.total === null ? null : tokens,
        tools: rollout ? rollout.tools : null,
        mcp: rollout ? rollout.mcp : null,
        skills: null,
      };
    });
  });
}
