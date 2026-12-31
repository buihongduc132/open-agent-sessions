/** What the readers of the cost pass share: the facts of one transcript and the sizes of its texts. */
import { asRecord } from "../stats/extract/common";
import { detectLoads, injectedBlocks } from "./detect";
import type { Fact, FactReader, ThreadMeta } from "./perf-types";

/**
 * A reader that looks at a line (latin1 view) before it is parsed: true = dealt with, the line is not parsed.
 * Most lines of a transcript give no fact, or only an id, a time and a number.
 */
export interface LineReader extends FactReader { raw?(line: string): boolean }

export class FactLog {
  readonly facts: Fact[] = [];
  readonly days = new Set<string>();
  private readonly requests = new Set<string>();
  private readonly contexts = new Map<string, number>();
  /** Calls that load something: only their results are measured. */
  private readonly loading = new Set<string>();

  day(ts: string | undefined): void {
    if (ts) this.days.add(ts.slice(0, 10));
  }
  input(ts: string | undefined): void {
    if (ts) this.facts.push({ t: "input", ts });
  }
  request(id: string, ts: string | undefined): void {
    if (!ts || this.requests.has(id)) return;
    this.requests.add(id);
    this.facts.push({ t: "request", id, ts });
  }
  context(id: string, tokens: number): void {
    if (this.contexts.get(id) === tokens) return;
    this.contexts.set(id, tokens);
    this.facts.push({ t: "ctx", id, tokens });
  }
  /** A tool call; `input` undefined = a call that cannot load anything. */
  call(id: string, request: string, tool?: string, input?: unknown): void {
    const loads = tool === undefined ? [] : detectLoads(tool, input);
    if (loads.length) this.loading.add(id);
    this.facts.push({ t: "call", id, request, loads });
  }
  loads(callId: string): boolean {
    return this.loading.has(callId);
  }
  result(id: string, ts: string | undefined, content: unknown): void {
    if (ts && this.loading.has(id)) this.facts.push({ t: "result", id, ts, chars: textChars(content), saved: savedPath(content) });
    this.input(ts);
  }
  inline(text: string, ts: string | undefined): void {
    if (ts) for (const block of injectedBlocks(text)) this.facts.push({ t: "inline", ts, ...block });
  }
  end(meta: ThreadMeta): { meta: ThreadMeta; facts: Fact[]; days: string[] } {
    return { meta, facts: this.facts, days: [...this.days] };
  }
}

/** The text blocks of a content value: a string, or blocks with `text`. */
export function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.map((b) => asRecord(b)?.text).filter((v): v is string => typeof v === "string");
}

export const textChars = (content: unknown): number => textsOf(content).reduce((n, v) => n + v.length, 0);

const SAVED_NOTE = /(?:[Ff]ull output saved to:|Output has been saved to) *(\/[^\s"'<]*\/tool-results\/[^\s"'<]+?)\.?(?=[\s"'<]|$)/;

/** The file an oversized result was saved to (R13), from the notice at its start. */
function savedPath(content: unknown): string | null {
  const first = textsOf(content)[0];
  return first ? (SAVED_NOTE.exec(first.slice(0, 2000))?.[1] ?? null) : null;
}

/** A raw line without one of these cannot hold a call that loads something (see detectLoads). */
export const LOAD_NEEDLE = /[Ss]kill|SKILL|_references|_script|tool-results|cmd_|cmd-pallet|cmds|commands|prompts/;
