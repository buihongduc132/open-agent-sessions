/**
 * Readers of the JSONL stores (plan B5): codex, agy, pi, grok, and the common loop (claude: readers-claude.ts).
 * A reader = its file list + needles + `parse` of one record; the common loop is `scanStore`.
 */
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectJsonlFiles } from "../adapters/fs-utils";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { agyProjects } from "../usage/extract-files";
import { detectInjected, detectToolUse, detectTyped, isDiscoveryCall } from "./detect";
import { readNewLines, type FileState } from "./jsonl";
import { useProject, type MountIo } from "./mounts";
import type { StoredEvent, UseLedger } from "./ledger";
import type { StoreRef, UseRef } from "./types";

export interface ReadResult {
  oldest: string | null;
  failed: string | null;
  /** Oldest prompt history entry (claude only, A3.1b). */
  typedOldest?: string | null;
}
export type StoreReader = (store: StoreRef, since: string, ledger: UseLedger, io?: MountIo) => ReadResult;

export interface Found {
  sessionId: string;
  ts: string | undefined;
  project: string | null;
  refs: UseRef[];
  /** Record id (claude): a forked session repeats records under the same id. */
  uuid?: string;
  loadCalls?: number;
  loadMs?: number;
  loadTokens?: number;
}

const DISCOVERY_WINDOW_MS = 120_000;

export function estimateToolTokens(tool: string, input: unknown): number {
  const raw = typeof input === "string" ? input : JSON.stringify(input ?? {});
  return Math.max(1, Math.ceil((tool.length + (raw?.length ?? 0)) / 4));
}

export class DiscoveryTracker {
  private bySession = new Map<string, { tsMs: number; tokens: number }[]>();

  note(sessionId: string, ts: string | undefined, tool: string, input: unknown): void {
    if (!ts || !isDiscoveryCall(tool, input)) return;
    const tsMs = Date.parse(ts);
    if (!Number.isFinite(tsMs)) return;
    const list = this.bySession.get(sessionId) ?? [];
    const pruned = list.filter((e) => tsMs - e.tsMs <= DISCOVERY_WINDOW_MS && tsMs >= e.tsMs);
    pruned.push({ tsMs, tokens: estimateToolTokens(tool, input) });
    this.bySession.set(sessionId, pruned);
  }

  consume(sessionId: string, ts: string | undefined, loadTokens: number): { loadCalls: number; loadMs: number; loadTokens: number } | undefined {
    if (!ts) return undefined;
    const tsMs = Date.parse(ts);
    if (!Number.isFinite(tsMs)) return undefined;
    const list = this.bySession.get(sessionId);
    const active = list?.filter((e) => tsMs - e.tsMs <= DISCOVERY_WINDOW_MS && tsMs >= e.tsMs) ?? [];
    if (list) this.bySession.delete(sessionId);
    if (!active.length) return { loadCalls: 1, loadMs: 0, loadTokens };
    return {
      loadCalls: active.length + 1,
      loadMs: Math.max(0, tsMs - active[0].tsMs),
      loadTokens: active.reduce((sum, e) => sum + e.tokens, 0) + loadTokens,
    };
  }
}

export function toEvents(store: StoreRef, found: Found, into: StoredEvent[]): void {
  if (!found.ts) return;
  for (const ref of found.refs) {
    const isLoad = ref.how === "called" || ref.how === "read";
    into.push({
      host: "",
      agent: store.agent,
      alias: store.alias,
      sessionId: found.sessionId,
      ts: found.ts,
      project: found.project,
      ...ref,
      uuid: found.uuid,
      ...(isLoad && found.loadCalls !== undefined ? { loadCalls: found.loadCalls } : {}),
      ...(isLoad && found.loadMs !== undefined ? { loadMs: found.loadMs } : {}),
      ...(isLoad && found.loadTokens !== undefined ? { loadTokens: found.loadTokens } : {}),
    });
  }
}

function collectToolRefs(
  tracker: DiscoveryTracker,
  sessionId: string,
  ts: string | undefined,
  calls: Iterable<{ name: string; input: unknown }>,
): { refs: UseRef[]; loadTokens: number } {
  const refs: UseRef[] = [];
  let loadTokens = 0;
  for (const { name, input } of calls) {
    tracker.note(sessionId, ts, name, input);
    const hit = detectToolUse(name, input);
    if (hit.some((r) => r.how === "called" || r.how === "read")) {
      loadTokens += estimateToolTokens(name, input);
    }
    refs.push(...hit);
  }
  return { refs, loadTokens };
}

function withPerf(
  tracker: DiscoveryTracker,
  sessionId: string,
  ts: string | undefined,
  refs: UseRef[],
  loadTokens: number,
): { loadCalls?: number; loadMs?: number; loadTokens?: number } {
  return refs.some((r) => r.how === "called" || r.how === "read")
    ? (tracker.consume(sessionId, ts, loadTokens) ?? {})
    : {};
}

/** Errors of one store: the first message is kept and the rest of the store is still read. */
export function failures(): { add(e: unknown, what: string): void; value(): string | null } {
  let first: string | null = null;
  let more = 0;
  return {
    add(e, what) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // deleted while we list
      if (first) more++;
      else first = `${what}: ${(e as Error).message.split("\n")[0]}`;
    },
    value: () => (first && more ? `${first} (+${more} more)` : first),
  };
}

export function fileText(file: string, bytes: number): string {
  const fd = openSync(file, "r");
  try {
    const buf = new Uint8Array(bytes);
    return new TextDecoder().decode(buf.subarray(0, readSync(fd, buf, 0, bytes, 0)));
  } finally {
    closeSync(fd);
  }
}

/** First record time of a transcript (the oldest proof of a file read from the start). */
export function firstTimestamp(file: string): string | undefined {
  const m = /"(?:timestamp|created_at)":\s*("[^"]+"|\d+)/.exec(fileText(file, 64 * 1024));
  return m ? toIso(JSON.parse(m[1])) : undefined;
}

interface FileParser {
  record(rec: Record<string, unknown>, state: FileState): Found | undefined;
  /** Runs on the state before it is stored. */
  finish?(state: FileState): void;
}

interface Spec {
  files: () => string[];
  needles: readonly string[];
  skip?: readonly string[];
  /** Called for every file, read or not; a returned time is a proof of how far back the store goes. */
  seen?(file: string, mtime: string): string | undefined;
  open(file: string, prev: FileState | null, mtime: string): FileParser;
}

/** Files older than `since` are not read; the others from their stored position. */
export function scanStore(store: StoreRef, since: string, ledger: UseLedger, spec: Spec): ReadResult {
  const failed = failures();
  const sinceMs = Date.parse(since);
  try {
    let oldest: string | null = null;
    const note = (iso: string | undefined) => {
      if (iso && (!oldest || iso < oldest)) oldest = iso;
    };
    for (const file of spec.files()) {
      try {
        const st = statSync(file);
        const mtime = new Date(st.mtimeMs).toISOString();
        note(spec.seen?.(file, mtime));
        if (st.mtimeMs < sinceMs) {
          note(mtime);
          continue;
        }
        const prev = ledger.fileState(file);
        // Unchanged: opening thousands of files to probe them is the cost of a later run.
        if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) continue;
        const parser = spec.open(file, prev, mtime);
        const events: StoredEvent[] = [];
        const next = readNewLines(
          file,
          prev,
          spec.needles,
          (rec, state) => {
            const found = parser.record(rec, state);
            if (found) toEvents(store, found, events);
          },
          spec.skip,
        );
        parser.finish?.(next);
        next.mtimeMs = st.mtimeMs;
        if (!prev) note(firstTimestamp(file));
        if (!prev || next.offset !== prev.offset || next.size !== prev.size || next.head !== prev.head || next.mtimeMs !== prev.mtimeMs) {
          ledger.commitFile(file, next, events);
        }
      } catch (error) {
        failed.add(error, file);
      }
    }
    if (oldest) ledger.noteOldest(store.agent, store.alias, oldest);
  } catch (error) {
    failed.add(error, store.root);
  }
  return finishResult(store, ledger, failed.value());
}

export function finishResult(store: StoreRef, ledger: UseLedger, failed: string | null): ReadResult {
  try {
    return { oldest: ledger.oldest(store.agent, store.alias), failed };
  } catch (error) {
    return { oldest: null, failed: failed ?? (error as Error).message };
  }
}

/** Needles every harness shares: the files and the names that a use can be written with. */
export const COMMON = [
  "SKILL.md", "prompts", "cmds/pi", "commands/pi", "cmd_get", "cmd_palette", "cmd_search", "cmd_list",
  "cmd-pallet", "skill_view", "skill_manage", "command-name>", ":cli-skill-", "skill/",
];
/** A typed `/x`: at the start of a JSON string or after a newline inside it. */
export const LEADING_SLASH = ['"content":"/', '"text":"/', "\\n/"];

/** Text blocks of a message: a string, or blocks with `text`. */
export function texts(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.map((b) => asRecord(b)?.text).filter((t): t is string => typeof t === "string");
}

export const typed = (content: unknown): UseRef[] => texts(content).flatMap(detectTyped);
export const injected = (content: unknown): UseRef[] => texts(content).flatMap(detectInjected);

function json(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------- codex

/** Enough for the whole session_meta line, which holds the instructions of the thread. */
const FIRST_LINE = 256 * 1024;
const CODEX_NEEDLES = [...COMMON, ...LEADING_SLASH, "session_meta", '"Skill"'];
const CODEX_SKIP = ['"type":"function_call_output"', '"type":"custom_tool_call_output"', '"type":"world_state"', '"type":"reasoning"', '"type":"compacted"'];

function codexToolCalls(payload: Record<string, unknown>): { name: string; input: unknown }[] {
  const name = asString(payload.name);
  if (payload.type === "function_call") return name ? [{ name, input: json(payload.arguments) }] : [];
  if (payload.type === "custom_tool_call") return name ? [{ name, input: payload.input }] : [];
  if (payload.type === "local_shell_call") return [{ name: "local_shell", input: payload }];
  return [];
}

function codexMessageRefs(payload: Record<string, unknown>, subagent: boolean): UseRef[] {
  if (payload.type !== "message" || subagent) return [];
  if (payload.role === "developer") return injected(payload.content);
  return payload.role === "user" ? typed(payload.content) : [];
}

export const readCodex: StoreReader = (store, since, ledger, io) =>
  scanStore(store, since, ledger, {
    files: () => collectJsonlFiles(store.root),
    needles: CODEX_NEEDLES,
    skip: CODEX_SKIP,
    open: (file) => {
      // the first line says whether this thread is a sub-agent: its messages are then its brief (D7)
      const meta = fileText(file, FIRST_LINE).split("\n")[0];
      const subagent = /"(?:subagent"|thread_source":"subagent)/.test(meta.slice(0, 4096));
      // a sub-agent rollout starts with a copy of the parent thread: records below this ordinal are that copy
      const ownFrom = Number(/"subagent_history_start_ordinal":\s*(\d+)/.exec(meta)?.[1] ?? 0);
      const tracker = new DiscoveryTracker();
      return {
        record(rec, state) {
          const payload = asRecord(rec.payload);
          if (!payload) return;
          if (rec.type === "session_meta") {
            state.sessionId ??= asString(payload.id) ?? asString(payload.session_id) ?? null;
            state.cwd ??= asString(payload.cwd) ?? null;
            return;
          }
          if (rec.type !== "response_item" || (typeof rec.ordinal === "number" && rec.ordinal < ownFrom)) return;
          const sessionId = state.sessionId ?? basename(file, ".jsonl");
          const ts = toIso(rec.timestamp);
          const toolCalls = codexToolCalls(payload);
          const { refs: toolRefs, loadTokens } = collectToolRefs(tracker, sessionId, ts, toolCalls);
          const refs = toolRefs.length ? toolRefs : codexMessageRefs(payload, subagent);
          if (!refs.length) return;
          return {
            sessionId,
            ts,
            project: useProject(state.cwd, io),
            refs,
            ...withPerf(tracker, sessionId, ts, refs, loadTokens),
          };
        },
      };
    },
  });

// ---------------------------------------------------------------- antigravity (agy)

const AGY_NEEDLES = [...COMMON, "USER_INPUT", '"Skill"'];

function agyToolCalls(rec: Record<string, unknown>): { name: string; input: unknown }[] {
  if (!Array.isArray(rec.tool_calls)) return [];
  const calls: { name: string; input: unknown }[] = [];
  for (const call of rec.tool_calls) {
    const c = asRecord(call);
    const name = asString(c?.name);
    if (name) calls.push({ name, input: c!.args });
  }
  return calls;
}

function agyTextRefs(rec: Record<string, unknown>): UseRef[] {
  const content = asString(rec.content);
  if (!content) return [];
  if (rec.type === "USER_INPUT") {
    const request = /<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|$)/.exec(content);
    return [...detectTyped(request ? request[1].trim() : content), ...detectInjected(content)];
  }
  if (rec.source === "SYSTEM_SDK" || rec.source === "SYSTEM") return detectInjected(content);
  return [];
}

export const readAntigravity: StoreReader = (store, since, ledger) => {
  let projects: Map<string, string> | null = null;
  return scanStore(store, since, ledger, {
    files: () => {
      const brain = join(store.root, "brain");
      return readdirSync(brain)
        .map((sid) => join(brain, sid, ".system_generated", "logs", "transcript_full.jsonl"))
        .filter((f) => existsSync(f));
    },
    needles: AGY_NEEDLES,
    open: (file) => {
      const sessionId = basename(dirname(dirname(dirname(file))));
      const tracker = new DiscoveryTracker();
      return {
        record(rec) {
          const ts = toIso(rec.created_at);
          const { refs: toolRefs, loadTokens } = collectToolRefs(tracker, sessionId, ts, agyToolCalls(rec));
          const refs = [...toolRefs, ...agyTextRefs(rec)];
          if (!refs.length) return;
          projects ??= agyProjects(store.root);
          return {
            sessionId,
            ts,
            project: projects.get(sessionId) ?? null,
            refs,
            ...withPerf(tracker, sessionId, ts, refs, loadTokens),
          };
        },
      };
    },
  });
};

// ---------------------------------------------------------------- pi

const PI_NEEDLES = [...COMMON, ...LEADING_SLASH, '"type":"session"', '"Skill"'];

export const readPi: StoreReader = (store, since, ledger, io) =>
  scanStore(store, since, ledger, {
    files: () => collectJsonlFiles(store.root),
    needles: PI_NEEDLES,
    skip: ['"role":"toolResult"'],
    open: (file) => {
      const tracker = new DiscoveryTracker();
      return {
        record(rec, state) {
          if (rec.type === "session") {
            state.sessionId = asString(rec.id) ?? state.sessionId;
            state.cwd = asString(rec.cwd) ?? state.cwd;
            return;
          }
          const message = rec.type === "message" ? asRecord(rec.message) : undefined;
          if (!message) return;
          const sessionId = state.sessionId ?? basename(file, ".jsonl");
          const ts = toIso(rec.timestamp) ?? toIso(message.timestamp);
          let refs: UseRef[] = [];
          let loadTokens = 0;
          if (message.role === "user") refs = [...typed(message.content), ...injected(message.content)];
          else if (message.role === "assistant" && Array.isArray(message.content)) {
            const calls: { name: string; input: unknown }[] = [];
            for (const block of message.content) {
              const b = asRecord(block);
              const name = b?.type === "toolCall" ? asString(b.name) : undefined;
              if (name) calls.push({ name, input: b!.arguments });
            }
            const res = collectToolRefs(tracker, sessionId, ts, calls);
            refs = res.refs;
            loadTokens = res.loadTokens;
          }
          if (!refs.length) return;
          return {
            sessionId,
            ts,
            project: useProject(state.cwd, io),
            refs,
            ...withPerf(tracker, sessionId, ts, refs, loadTokens),
          };
        },
      };
    },
  });

// ---------------------------------------------------------------- grok

const GROK_NEEDLES = [...COMMON, "user_query", '"Skill"'];

function grokToolCalls(rec: Record<string, unknown>): { name: string; input: unknown }[] {
  if (rec.type !== "assistant" || !Array.isArray(rec.tool_calls)) return [];
  const calls: { name: string; input: unknown }[] = [];
  for (const call of rec.tool_calls) {
    const c = asRecord(call);
    const fn = asRecord(c?.function) ?? c;
    const name = asString(fn?.name);
    if (name) calls.push({ name, input: json(fn!.arguments) });
  }
  return calls;
}

function grokUserRefs(rec: Record<string, unknown>): UseRef[] {
  if (rec.type !== "user") return [];
  return texts(rec.content).flatMap((t) =>
    [...t.matchAll(/<user_query>([\s\S]*?)(?:<\/user_query>|$)/g)].flatMap((m) => detectTyped(m[1].trim())),
  );
}

/** `summary.json` beside a chat history: creation time and cwd (no other field is used). */
function grokSummary(dir: string): { created?: string; cwd?: string } {
  try {
    const s = JSON.parse(fileText(join(dir, "summary.json"), 1 << 20));
    return { created: toIso(s?.created_at), cwd: asString(s?.info?.cwd) };
  } catch {
    return {};
  }
}

export const readGrok: StoreReader = (store, since, ledger, io) =>
  scanStore(store, since, ledger, {
    files: () => collectJsonlFiles(store.root).filter((f) => basename(f) === "chat_history.jsonl"),
    needles: GROK_NEEDLES,
    skip: ['"type":"tool_result"'],
    // a session without any use still dates the store (A3.4)
    seen: (file, mtime) => grokSummary(dirname(file)).created ?? mtime,
    open: (file, prev, mtime) => {
      const dir = dirname(file);
      const summary = grokSummary(dir);
      const ts = prev?.ts ?? summary.created ?? mtime;
      const sessionId = basename(dir);
      const tracker = new DiscoveryTracker();
      return {
        record(rec) {
          const { refs: toolRefs, loadTokens } = collectToolRefs(tracker, sessionId, ts, grokToolCalls(rec));
          const refs = toolRefs.length ? toolRefs : grokUserRefs(rec);
          if (!refs.length) return;
          return {
            sessionId,
            ts,
            project: useProject(summary.cwd, io),
            refs,
            ...withPerf(tracker, sessionId, ts, refs, loadTokens),
          };
        },
        finish: (state) => {
          state.ts = ts;
        },
      };
    },
  });
