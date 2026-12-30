/** Claude transcript records -> facts. */
import { basename, dirname } from "node:path";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { claudeRequest } from "../usage/claude";
import { BUILTIN_SLASH, normalizeName } from "./detect";
import { FactLog, LOAD_NEEDLE, textChars, textsOf, type LineReader } from "./perf-facts";
import { claudeList } from "./perf-lists";
import type { OpenReader, ThreadMeta } from "./perf-types";
import type { RefKind, StoreRef } from "./types";

const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/;

/** The item of a typed slash command; its expansion is the next `isMeta` record. */
function typedCommand(content: unknown): { kind: RefKind; name: string } | null {
  for (const text of textsOf(content)) {
    const raw = COMMAND_NAME.exec(text)?.[1]?.replace(/[.:]+$/, "");
    if (raw && !BUILTIN_SLASH.has(raw)) return normalizeName(raw);
  }
  return null;
}

class ClaudeReader implements LineReader {
  private readonly log = new FactLog();
  private readonly thread: string;
  private sessionId: string | null = null;
  private command: { kind: RefKind; name: string } | null = null;
  private readonly skillCalls = new Set<string>();
  private anon = 0;

  constructor(private readonly file: string, private readonly store: StoreRef) {
    this.thread = basename(file, ".jsonl");
  }

  push(rec: Record<string, unknown>): void {
    const ts = toIso(rec.timestamp);
    this.sessionId ??= asString(rec.sessionId) ?? null;
    this.log.day(ts);
    if (rec.type === "assistant") this.assistant(rec, ts);
    else if (rec.type === "user") this.user(rec, ts);
    else if (rec.type === "attachment") this.attachment(rec, ts);
    else if (rec.type === "system" && rec.subtype === "compact_boundary") this.log.facts.push({ t: "compact" });
  }

  private assistant(rec: Record<string, unknown>, ts: string | undefined): void {
    this.command = null;
    const message = asRecord(rec.message);
    // written by the harness (API errors): not a request of the model
    if (!message || message.model === "<synthetic>") return;
    const request = claudeRequest(rec);
    const id = asString(message.id) ?? `${this.thread}#anon${this.anon++}`;
    this.log.request(id, ts);
    if (request) this.log.context(id, request.input + request.cacheRead + request.cacheWrite);
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const b = asRecord(block);
      const name = b?.type === "tool_use" ? asString(b.name) : undefined;
      const callId = asString(b?.id);
      if (!name || !callId) continue;
      if (name === "Skill") this.skillCalls.add(callId);
      this.log.call(callId, id, name, b!.input);
    }
  }

  private user(rec: Record<string, unknown>, ts: string | undefined): void {
    const content = asRecord(rec.message)?.content;
    const results = (Array.isArray(content) ? content : []).map(asRecord).filter((b) => b?.type === "tool_result");
    if (results.length) {
      for (const r of results) this.log.result(asString(r!.tool_use_id) ?? "", ts, r!.content);
      return;
    }
    const source = asString(rec.sourceToolUseID);
    if (rec.isMeta === true) {
      // B2: the body of a Skill call; else the expansion of a typed command
      if (source) {
        if (this.skillCalls.has(source) && this.log.loads(source)) this.log.facts.push({ t: "body", id: source, chars: textChars(content) });
      } else if (this.command && ts) {
        this.log.facts.push({ t: "inline", ts, ...this.command, chars: textChars(content) });
        this.command = null;
      }
    } else this.command = rec.isSidechain === true ? null : typedCommand(content);
    this.log.input(ts);
  }

  private attachment(rec: Record<string, unknown>, ts: string | undefined): void {
    const a = asRecord(rec.attachment);
    if (a?.type === "skill_listing") {
      const text = asString(a.content);
      if (text) this.log.facts.push({ t: "list", ...claudeList(text) });
    } else if (a?.type === "hook_additional_context") {
      for (const text of [a.content].flat()) if (typeof text === "string") this.log.inline(text, ts);
    } else if (a?.type === "queued_command") this.log.input(ts);
  }

  // ------------------------------------------------------------ lines that need no parse

  raw(line: string): boolean {
    // request logs of the harness, often the largest lines
    if (line.startsWith('{"type":"api-request')) return true;
    if (line.includes('"message":{"role":"user"')) return this.rawResult(line);
    if (line.includes('"type":"assistant"') && line.includes('"role":"assistant"')) return this.rawAssistant(line);
    const attachment = /"attachment":\{"type":"([a-z_]+)"/.exec(line.slice(0, 600))?.[1];
    if (attachment) {
      if (attachment === "skill_listing" || attachment === "hook_additional_context" || attachment === "queued_command") return false;
      return this.dated(line);
    }
    if (line.includes('"type":"attachment"') || line.includes('"subtype":"compact_boundary"')) return false;
    if (line.includes('"type":"system"')) return this.dated(line);
    return true;
  }

  private time(line: string): string | undefined {
    this.sessionId ??= /"sessionId":"([^"\\]+)"/.exec(line)?.[1] ?? null;
    return toIso(/"uuid":"[^"\\]*","timestamp":"([^"\\]+)"/.exec(line)?.[1]);
  }

  /** false = no time found where it is expected: parse. */
  private dated(line: string): boolean {
    const ts = this.time(line);
    this.log.day(ts);
    return ts !== undefined;
  }

  /** A tool result of a call that loads nothing is only an input. */
  private rawResult(line: string): boolean {
    if (!line.includes('"type":"tool_result"')) return false;
    const ids = [...line.matchAll(/"tool_use_id":"([^"\\]+)"/g)];
    if (!ids.length || ids.some((m) => this.log.loads(m[1]))) return false;
    const ts = this.time(line);
    if (!ts) return false;
    this.log.day(ts);
    this.log.input(ts);
    return true;
  }

  private rawAssistant(line: string): boolean {
    if (line.includes('"model":"<synthetic>"')) return false;
    let calls: RegExpMatchArray[] = [];
    if (line.includes('"type":"tool_use"')) {
      if (LOAD_NEEDLE.test(line)) return false;
      calls = [...line.matchAll(/"type":"tool_use","id":"([^"\\]+)"/g)];
      if (calls.length !== line.split('"type":"tool_use"').length - 1) return false;
    }
    const id = /"id":"(msg_[^"\\]+)"/.exec(line)?.[1];
    const at = line.lastIndexOf('"usage":{');
    if (!id || at < 0) return false;
    const usage = line.slice(at, at + 600);
    const count = (key: string) => Number(new RegExp(`"${key}":(\\d+)`).exec(usage)?.[1] ?? 0);
    const ts = this.time(line);
    if (!ts || !usage.includes('"input_tokens":')) return false;
    this.command = null;
    this.log.day(ts);
    this.log.request(id, ts);
    this.log.context(id, count("input_tokens") + count("cache_read_input_tokens") + count("cache_creation_input_tokens"));
    for (const call of calls) this.log.call(call[1], id);
    return true;
  }

  end() {
    const sub = dirname(this.file).endsWith("/subagents");
    const meta: ThreadMeta = {
      agent: this.store.agent,
      alias: this.store.alias,
      sessionId: this.sessionId ?? (sub ? basename(dirname(dirname(this.file))) : this.thread),
      thread: this.thread,
    };
    return this.log.end(meta);
  }
}

export const openClaude: OpenReader = (file, store) => new ClaudeReader(file, store);
