/** Rows of one hermes session -> facts, through the same reader shape. Request id = `<sessionId>:<message id>`. */
import type { FactReader } from "./perf-types";
import type { StoreRef } from "./types";

export interface HermesSession { id: string; system_prompt: string | null }

/** `push` takes the rows of `messages` (id, role, content, tool_calls, tool_call_id, timestamp) in id order. */
export function openHermesSession(_store: StoreRef, _session: HermesSession): FactReader {
  throw new Error("not implemented");
}
