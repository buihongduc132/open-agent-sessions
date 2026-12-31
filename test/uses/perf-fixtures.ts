/**
 * Shared helpers of the cost-pass tests (plan flow/plans/2026-12-30-cmd-skill-perf.md, rules R1-R14). No tests here.
 * Record shapes follow real records of each harness; every text is invented.
 */
import { load, at } from "./fixtures";
import { claudeAssistant, claudeAttachment, claudeUser } from "./stores";
import type { Fact, LoadRef, ThreadMeta, ThreadPerf } from "../../src/uses/perf-types";
import type { RefKind, StoreRef } from "../../src/uses/types";

/** ISO `seconds` after 2026-12-20T10:00:00Z. */
export const t = (seconds: number): string => new Date(Date.parse(at(0)) + Math.round(seconds * 1000)).toISOString();

export const store = (agent: string, alias = "main", root = "/nonexistent-oas/store"): StoreRef => ({ agent, alias, root });

// ------------------------------------------------------------------ facts
export const META: ThreadMeta = { agent: "claude", alias: "main", sessionId: "s1", thread: "th1" };

export const item = (name: string, kind: RefKind = "cmd", route: "tool" | "file" = "tool"): LoadRef => ({ target: "item", kind, name, route });
export const saved = (path: string): LoadRef => ({ target: "saved", kind: "any", name: path, route: "file" });
export const search = (): LoadRef => ({ target: "search", kind: "cmd", name: "", route: "tool" });

export const input = (s: number): Fact => ({ t: "input", ts: t(s) });
export const request = (id: string, s: number): Fact => ({ t: "request", id, ts: t(s) });
export const ctx = (id: string, tokens: number): Fact => ({ t: "ctx", id, tokens });
export const call = (id: string, req: string, ...loads: LoadRef[]): Fact => ({ t: "call", id, request: req, loads });
/** A tool result is also an input. */
export const result = (id: string, s: number, chars: number, savedTo: string | null = null): Fact[] => [
  { t: "result", id, ts: t(s), chars, saved: savedTo },
  input(s),
];
export const inline = (s: number, name: string, chars: number, kind: RefKind = "cmd"): Fact => ({ t: "inline", ts: t(s), kind, name, chars });
export const list = (cmd: [number, number], ref: [number, number], skill: [number, number]): Fact => ({
  t: "list",
  cmd: { lines: cmd[0], chars: cmd[1] },
  ref: { lines: ref[0], chars: ref[1] },
  skill: { lines: skill[0], chars: skill[1] },
});
export const compact: Fact = { t: "compact" };

export async function track(facts: Fact[], foreign: string[] = [], meta: ThreadMeta = META): Promise<ThreadPerf> {
  return (await load("uses/perf-track")).trackThread(meta, facts, new Set(foreign));
}

/** Records through a reader, then through trackThread. */
export async function readThread(
  reader: { push(rec: Record<string, unknown>): void; end(): { meta: ThreadMeta; facts: Fact[]; days: string[] } },
  records: unknown[],
) {
  for (const rec of records) reader.push(rec as Record<string, unknown>);
  const out = reader.end();
  const perf = await track(out.facts, [], out.meta);
  return { ...out, perf };
}

// ------------------------------------------------------------------ claude records
export interface Usage {
  input_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
}
export const usage = (input_tokens = 10, cache_creation_input_tokens = 0, cache_read_input_tokens = 0): Usage => ({
  input_tokens,
  cache_creation_input_tokens,
  cache_read_input_tokens,
  output_tokens: 50,
});

export const toolUse = (id: string, name: string, args: unknown) => ({ type: "tool_use", id, name, input: args, caller: { type: "direct" } });
export const textBlock = (text: string) => ({ type: "text", text });

/** One record of one content block; records of one request share `msgId`. */
export const reply = (sid: string, s: number, msgId: string, block: Record<string, unknown>, u: Usage = usage(), over: Record<string, unknown> = {}) =>
  claudeAssistant(sid, t(s), block, {
    message: { model: "claude-test", id: msgId, type: "message", role: "assistant", content: [block], usage: u },
    ...over,
  });

export const toolResult = (sid: string, s: number, useId: string, content: unknown, over: Record<string, unknown> = {}) =>
  claudeUser(sid, t(s), [{ type: "tool_result", tool_use_id: useId, content }], over);

/** The body of a Skill call: the next user record, isMeta, tied by sourceToolUseID. */
export const skillBody = (sid: string, s: number, useId: string, text: string) =>
  claudeUser(sid, t(s), [{ type: "text", text }], { isMeta: true, sourceToolUseID: useId, turnCompanion: true });

export const listing = (sid: string, s: number, content: string, isInitial = true) =>
  claudeAttachment(sid, t(s), { type: "skill_listing", content, skillCount: 1, isInitial, names: [], digests: [] });

export const compactBoundary = (sid: string, s: number) => ({
  parentUuid: null,
  isSidechain: false,
  type: "system",
  subtype: "compact_boundary",
  content: "Conversation compacted",
  level: "info",
  compactMetadata: { trigger: "auto", preTokens: 1000, postTokens: 100 },
  uuid: `cb-${s}`,
  timestamp: t(s),
  sessionId: sid,
});

export const savedNotice = (path: string): string =>
  `<persisted-output>\nOutput too large (90.2KB). Full output saved to: ${path}\n\nPreview (first 2KB):\nabc\n...\n</persisted-output>`;

/** Sum of the line lengths, and the same with one newline per line: both readings of "chars" of a list. */
export const sizeRange = (lines: string[]): [number, number] => {
  const sum = lines.reduce((n, l) => n + l.length, 0);
  return [sum, sum + lines.length];
};
