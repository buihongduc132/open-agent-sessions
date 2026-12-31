/** Rows of one hermes session -> facts, through the same reader shape. Request id = `<sessionId>:<message id>`. */
import { asString, toIso } from "../stats/extract/common";
import { FactLog } from "./perf-facts";
import { hermesList } from "./perf-lists";
import type { FactReader } from "./perf-types";
import { hermesCalls } from "./readers-db";
import type { StoreRef } from "./types";

export interface HermesSession { id: string; system_prompt: string | null }

const SUMMARY = "[CONTEXT COMPACTION";

/** A compaction appends the kept rows again: new message ids, often new times, sometimes shortened arguments. */
class Copies {
  private readonly calls = new Set<string>();
  private readonly answered = new Set<string>();
  private readonly texts = new Set<string>();

  /** True = the row is a copy. Call ids say so for calls and results; a text needs its time, or a copy next to it. */
  has(row: Record<string, unknown>, callIds: (string | undefined)[], inRun: boolean): boolean {
    const answers = asString(row.tool_call_id);
    if (row.role === "tool" && answers) return !added(this.answered, answers);
    if (callIds.length && callIds.every((id) => id !== undefined)) return callIds.map((id) => !added(this.calls, id!)).every(Boolean);
    const text = `${row.role} ${Bun.hash(String(row.tool_calls ?? "") + String(row.content ?? ""))}`;
    const sameTime = !added(this.texts, `${text} ${row.timestamp}`);
    const sameText = !added(this.texts, text);
    return sameTime || (inRun && sameText);
  }
}
/** False when the set held it already. */
function added(set: Set<string>, value: string): boolean {
  const before = set.size;
  return set.add(value).size > before;
}

/** `push` takes the rows of `messages` (id, role, content, tool_calls, tool_call_id, timestamp) in id order. */
export function openHermesSession(store: StoreRef, session: HermesSession): FactReader {
  const log = new FactLog();
  const list = session.system_prompt ? hermesList(session.system_prompt) : null;
  const sendList = () => void (list && log.facts.push({ t: "list", ...list }));
  sendList();
  const copies = new Copies();
  let compacting = false;
  return {
    push(row) {
      const content = asString(row.content);
      const calls = row.role === "assistant" ? hermesCalls(row.tool_calls) : [];
      // the summary is written by the harness: no request, no input
      if (copies.has(row, calls.map((c) => c.id ?? undefined), compacting) || content?.startsWith(SUMMARY)) {
        if (!compacting) {
          log.facts.push({ t: "compact" });
          sendList(); // the context is built again, with the system prompt
        }
        compacting = true;
        return;
      }
      compacting = false;
      const ts = toIso(row.timestamp);
      log.day(ts);
      if (row.role === "user") {
        if (content) log.inline(content, ts);
        log.input(ts);
      } else if (row.role === "assistant") {
        // message ids restart in every state.db: the session makes them unique
        const request = `${session.id}:${row.id}`;
        log.request(request, ts);
        calls.forEach((call, i) => log.call(call.id ?? `${request}.${i}`, request, call.name, call.args));
      } else if (row.role === "tool") log.result(asString(row.tool_call_id) ?? "", ts, row.content);
    },
    end: () => log.end({ agent: store.agent, alias: store.alias, sessionId: session.id, thread: session.id }),
  };
}
