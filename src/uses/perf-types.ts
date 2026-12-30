/**
 * Frozen contract of the cost pass of `oas skills` (plan flow/plans/2026-12-30-cmd-skill-perf.md, rules R1-R14).
 * Sizes, times, names and ids only: never the text of a prompt or a tool result.
 * A bump of PERF_RULES_VERSION reads every transcript again; that is longer than the ssh limit of a fleet run, so run
 * `oas skills --local-only` once by hand on every machine afterwards.
 */
import type { ItemKind, RefKind, StoreRef } from "./types";

export const PERF_RULES_VERSION = "perf-1";
export const MAX_WAIT_MS = 600_000;           // longer = a person or a queue was waited for: not measured
export const SAME_LOAD_MS = 600_000;          // a further read of the same item within this time is the same load
export const SEARCH_BEFORE_MS = 120_000;      // a search counts for the next item loaded within this time
export type LoadTarget = "item" | "ref" | "search";
export type LoadRoute = "tool" | "file" | "inline";
/** "saved" = a read of a saved, oversized result (name = its path): trackThread turns it into a further step of that load, or drops it. */
/** item: as detectToolUse (called | read). ref: name = "_references/…" | "_script/…" (kind cmd) or "<skill>/<path>" (kind skill). search: name "". */
export interface LoadRef { target: LoadTarget | "saved"; kind: RefKind; name: string; route: Exclude<LoadRoute, "inline"> }

export interface LoadStep {
  agent: string; alias: string; sessionId: string;
  thread: string;                 // transcript id; a sub-agent has its own
  request: string | null;         // id of the model request; null = inline
  ts: string;                     // when the wait began
  target: LoadTarget; kind: RefKind; name: string; route: LoadRoute;
  waitMs: number | null;          // last input before the request -> result of the call; null = no result or > MAX_WAIT_MS
  share: number;                  // part of the request: 1 / (tool calls in it × targets in the call); inline 0
  calls: number;                  // part of the call: 1 / targets in it; inline 0
  chars: number | null;           // part of the text that came back
  ctx: number | null;             // context tokens of the request
  after: number;                  // requests that send the text again: those after the first request that got it, up to the next compaction
}
/** Sums over threads that started on `day`. chars = every sending; carried = chars × later requests up to compaction. */
export interface ListSum { lines: number; chars: number; carried: number }
export interface ThreadSum {
  agent: string; alias: string; day: string; threads: number; listed: number; requests: number;
  cmd: ListSum; ref: ListSum; skill: ListSum;
}
/** One session with a record on one UTC day; every harness. */
export type ActiveDay = [agent: string, alias: string, sessionId: string, day: string];
export interface PerfPayload { steps: LoadStep[]; threads: ThreadSum[]; active: ActiveDay[]; unread: string[] /* "<agent>:<alias>" */ }

export interface LoadRow {
  kind: ItemKind; name: string; host: string; agent: string; alias: string; sessionId: string; day: string;
  route: LoadRoute;               // of the first item step
  calls: number; requests: number; searches: number; refs: number;     // calls, requests = sums of the shares
  waitMs: number | null;          // sum over the distinct requests of the load; null = one of them is not measured
  waitShareMs: number | null;     // its part of those waits (R4); this one is summed for total time
  tokens: number;                 // all text of the load
  usd: { text: number; requests: number; kept: number };
}
export interface PerfReport {
  rates: { model: string; readUsd: number; writeUsd: number; charsPerToken: 4 };   // USD per token
  ctxTokens: number;              // median context of a measured request; used where a harness gives none
  loads: LoadRow[];
  lists: { host: string; agent: string; group: "cmd" | "ref" | "skill"; threads: number; listed: number; requests: number;
           linesPerThread: number; tokensPerThread: number; usd: { text: number; kept: number } }[];
  loose: { refs: number; searches: number; tokens: number; usd: number };          // steps that belong to no item
  unmeasured: string[];           // harnesses with uses in the window and without a perf reader
  unread: string[];               // "<agent> on <host>": store on a network disk or failed
  leftOut: { host: string; agent: string; alias: string; from: string; sessions: number }[];   // stores whose proven evidence starts inside the window (R8)
  missing: string[];              // machines without perf data
}

// ---------------------------------------------------------------- reader family

export interface Size { lines: number; chars: number }
export type Fact =
  | { t: "input"; ts: string }                                   // user text or any tool result: the model can go on
  | { t: "request"; id: string; ts: string }                     // first record of a model request; a repeated id is ignored
  | { t: "ctx"; id: string; tokens: number }                     // context of that request; may come after its calls (codex)
  | { t: "call"; id: string; request: string; loads: LoadRef[] } // every tool call; loads = [] for other calls
  | { t: "result"; id: string; ts: string; chars: number; saved: string | null }  // saved = file of an oversized result
  | { t: "body"; id: string; chars: number }                     // claude Skill body: replaces the size of the result
  | { t: "inline"; ts: string; kind: RefKind; name: string; chars: number }
  | { t: "list"; cmd: Size; ref: Size; skill: Size }
  | { t: "compact" };
export interface ThreadMeta { agent: string; alias: string; sessionId: string; thread: string }
export interface ThreadPerf { steps: LoadStep[]; day: string | null; requests: number; listed: boolean;
                              cmd: ListSum; ref: ListSum; skill: ListSum }
export interface FactReader { push(rec: Record<string, unknown>): void; end(): { meta: ThreadMeta; facts: Fact[]; days: string[] } }
export type OpenReader = (file: string, store: StoreRef) => FactReader;         // sees file name + first line (sub-agent, ordinal)
