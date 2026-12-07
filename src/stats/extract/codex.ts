/**
 * Plan Task 5 [U2]. codex session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
 * Missing or locked DB -> [] plus one stderr line; never throws.
 */
import type { AgentEntry } from "../../config/types";
import type { AdapterSessionStats } from "../types";

/** opts.rolloutTools default false (tools/mcp/skills null) until the T5 benchmark passes (A1). */
export function extractCodexStats(dbPath: string, entry: AgentEntry, opts?: { rolloutTools?: boolean }): AdapterSessionStats[] {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard extractCodexStats");
}
