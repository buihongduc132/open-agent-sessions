/**
 * Codex rollout records -> facts. A request opens at the first model record after an input and closes at
 * `token_count`, which gives its context. Request id = `<thread>#<n>`.
 */
import { basename } from "node:path";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { tokenCount } from "../usage/codex-turns";
import { FactLog, LOAD_NEEDLE, textsOf, type LineReader } from "./perf-facts";
import { codexList } from "./perf-lists";
import type { OpenReader } from "./perf-types";
import type { StoreRef } from "./types";

/** `response_item` types that the model writes. */
const MODEL = new Set(["reasoning", "function_call", "custom_tool_call", "local_shell_call", "web_search_call", "tool_search_call"]);
const CALLS = new Set(["function_call", "custom_tool_call", "local_shell_call"]);
const OUTPUTS = new Set(["function_call_output", "custom_tool_call_output", "local_shell_call_output", "tool_search_output"]);
/** The start of a rollout line: time, ordinal, type, payload type. */
const HEAD = /^\{"timestamp":"([^"\\]+)",(?:"ordinal":(\d+),)?"type":"([a-z_]+)"(?:,"payload":\{"type":"([a-z_]+)")?/;

class CodexReader implements LineReader {
  private readonly log = new FactLog();
  private sessionId: string | null = null;
  /** A sub-agent rollout starts with a copy of its parent: records below this ordinal are that copy. */
  private ownFrom = 0;
  private open: string | null = null;
  private count = 0;

  constructor(private readonly file: string, private readonly store: StoreRef) {}

  private get thread(): string {
    return this.sessionId ?? basename(this.file, ".jsonl");
  }

  private model(ts: string | undefined): string | null {
    if (this.open || !ts) return this.open;
    this.open = `${this.thread}#${++this.count}`;
    this.log.request(this.open, ts);
    return this.open;
  }

  private user(ts: string | undefined): void {
    this.open = null; // a turn that was stopped has no token_count
    this.log.input(ts);
  }

  push(rec: Record<string, unknown>): void {
    const payload = asRecord(rec.payload);
    const ts = toIso(rec.timestamp);
    if (rec.type === "session_meta") {
      this.log.day(ts);
      if (this.sessionId !== null || !payload) return;
      this.sessionId = asString(payload.id) ?? asString(payload.session_id) ?? null;
      this.ownFrom = Number(payload.subagent_history_start_ordinal ?? 0);
      return;
    }
    if (typeof rec.ordinal === "number" && rec.ordinal < this.ownFrom) return;
    this.log.day(ts);
    if (rec.type === "compacted") this.log.facts.push({ t: "compact" });
    else if (rec.type === "event_msg") {
      const last = tokenCount(rec)?.last;
      if (!last || !this.open) return;
      this.log.context(this.open, Number(last.input_tokens ?? 0));
      this.open = null;
    } else if (rec.type === "response_item" && payload) this.item(payload, ts);
  }

  private item(payload: Record<string, unknown>, ts: string | undefined): void {
    const type = asString(payload.type) ?? "";
    if (type === "message") return this.message(payload, ts);
    if (type === "agent_message") return this.log.input(ts);
    const callId = asString(payload.call_id) ?? asString(payload.id) ?? "";
    if (OUTPUTS.has(type)) return this.log.result(callId, ts, payload.output);
    if (!MODEL.has(type)) return;
    const request = this.model(ts);
    if (!request || type === "reasoning") return;
    if (type === "function_call" || type === "custom_tool_call") {
      const name = asString(payload.name);
      this.log.call(callId, request, name, type === "function_call" ? payload.arguments : payload.input);
    } else if (type === "local_shell_call") this.log.call(callId, request, "local_shell", payload);
    else this.log.call(callId, request);
  }

  private message(payload: Record<string, unknown>, ts: string | undefined): void {
    if (payload.role === "assistant") return void this.model(ts);
    if (payload.role === "user") return this.user(ts);
    if (payload.role !== "developer") return;
    const texts = textsOf(payload.content);
    const list = codexList(texts.join("\n"));
    if (list) this.log.facts.push({ t: "list", ...list });
    for (const text of texts) this.log.inline(text, ts);
  }

  raw(line: string): boolean {
    const head = HEAD.exec(line.slice(0, 300));
    if (!head) return false;
    const [, time, ordinal, type, sub] = head;
    if (type === "session_meta") return false;
    if (ordinal !== undefined && Number(ordinal) < this.ownFrom) return true;
    if (type === "event_msg" && sub === "token_count") return false;
    const ts = toIso(time);
    if (type === "response_item" && sub !== undefined) return this.rawItem(line, sub, ts);
    if (type === "response_item") return false;
    this.log.day(ts);
    if (type === "compacted") this.log.facts.push({ t: "compact" });
    return true;
  }

  private rawItem(line: string, sub: string, ts: string | undefined): boolean {
    const done = () => (this.log.day(ts), true);
    if (sub === "message") {
      const role = /"role":"([a-z]+)"/.exec(line.slice(0, 500))?.[1];
      if (role === "assistant") this.model(ts);
      else if (role === "user") this.user(ts);
      else return false;
      return done();
    }
    if (sub === "reasoning") this.model(ts);
    else if (sub === "agent_message") this.log.input(ts);
    else if (CALLS.has(sub) || OUTPUTS.has(sub)) {
      const callId = /"call_id":"([^"\\]+)"/.exec(line)?.[1];
      if (!callId) return false;
      if (CALLS.has(sub)) {
        if (LOAD_NEEDLE.test(line)) return false;
        const request = this.model(ts);
        if (request) this.log.call(callId, request);
      } else {
        if (this.log.loads(callId)) return false;
        this.log.input(ts);
      }
    } else if (MODEL.has(sub)) return false;
    return done();
  }

  end() {
    return this.log.end({ agent: this.store.agent, alias: this.store.alias, sessionId: this.thread, thread: this.thread });
  }
}

export const openCodex: OpenReader = (file, store) => new CodexReader(file, store);
