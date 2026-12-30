/** Rows of one hermes session -> facts, through the same reader shape. Request id = `<sessionId>:<message id>`. */
import { asString, toIso } from "../stats/extract/common";
import { FactLog } from "./perf-facts";
import { hermesList } from "./perf-lists";
import type { FactReader } from "./perf-types";
import { hermesCalls } from "./readers-db";
import type { StoreRef } from "./types";

export interface HermesSession { id: string; system_prompt: string | null }

/** `push` takes the rows of `messages` (id, role, content, tool_calls, tool_call_id, timestamp) in id order. */
export function openHermesSession(store: StoreRef, session: HermesSession): FactReader {
  const log = new FactLog();
  const list = session.system_prompt ? hermesList(session.system_prompt) : null;
  if (list) log.facts.push({ t: "list", ...list });
  return {
    push(row) {
      const ts = toIso(row.timestamp);
      log.day(ts);
      if (row.role === "user") {
        const content = asString(row.content);
        if (content) log.inline(content, ts);
        log.input(ts);
      } else if (row.role === "assistant") {
        // message ids restart in every state.db: the session makes them unique
        const request = `${session.id}:${row.id}`;
        log.request(request, ts);
        hermesCalls(row.tool_calls).forEach((call, i) => log.call(call.id ?? `${request}.${i}`, request, call.name, call.args));
      } else if (row.role === "tool") log.result(asString(row.tool_call_id) ?? "", ts, row.content);
    },
    end: () => log.end({ agent: store.agent, alias: store.alias, sessionId: session.id, thread: session.id }),
  };
}
