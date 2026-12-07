/**
 * Plan Task 5 [U2]. hermes session stats extractor (SQLite opened readonly and always closed; metadata only, G8).
 * Missing or locked DB -> [] plus one stderr line; never throws.
 */
import type { AgentEntry } from "../../config/types";
import type { AdapterSessionStats } from "../types";

export function extractHermesStats(dbPath: string, entry: AgentEntry): AdapterSessionStats[] {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard extractHermesStats");
}
