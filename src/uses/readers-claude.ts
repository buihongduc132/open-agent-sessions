/**
 * Reader of the claude stores (plan B5): transcripts (tool calls, hook context, typed and queued prompts) and the
 * `history.jsonl` beside a store, for sessions whose transcript is deleted.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectJsonlFiles } from "../adapters/fs-utils";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { detectToolUse } from "./detect";
import { readNewLines } from "./jsonl";
import type { StoredEvent, UseLedger } from "./ledger";
import { NOT_READ, isNetworkPath, networkTarget, useProject, type MountIo } from "./mounts";
import {
  COMMON,
  LEADING_SLASH,
  failures,
  finishResult,
  firstTimestamp,
  injected,
  scanStore,
  toEvents,
  typed,
  type StoreReader,
} from "./readers-jsonl";
import type { StoreRef, UseRef } from "./types";

const CLAUDE_NEEDLES = [...COMMON, ...LEADING_SLASH, '"prompt":"/', '"Skill"'];
/** Lines that are never a use (D7) and large. */
const CLAUDE_SKIP = ['"type":"tool_result"', '"type":"skill_listing"', '"type":"prompt_snapshot"', '"type":"instructions"', '"type":"api-request'];

function claudeRefs(rec: Record<string, unknown>): UseRef[] {
  if (rec.type === "assistant") {
    const content = asRecord(rec.message)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) => {
      const b = asRecord(block);
      const name = b?.type === "tool_use" ? asString(b.name) : undefined;
      return name ? detectToolUse(name, b!.input) : [];
    });
  }
  // text of a sub-agent is its brief (D7)
  if (rec.isSidechain === true) return [];
  if (rec.type === "attachment") {
    const a = asRecord(rec.attachment);
    if (a?.type === "hook_additional_context") return injected([a.content].flat().map((text) => ({ text })));
    if (a?.type === "queued_command" && !a.isMeta) return typed(a.prompt);
    return [];
  }
  if (rec.type !== "user" || rec.isMeta === true || rec.isCompactSummary === true) return [];
  const content = asRecord(rec.message)?.content;
  if (Array.isArray(content) && content.some((b) => asRecord(b)?.type === "tool_result")) return [];
  return typed(content);
}

/** `<home>/.claude*` dirs that hold `projects`, sorted: history owners and known transcripts. */
function claudeDirs(home: string, io?: MountIo): string[] {
  try {
    return readdirSync(home)
      .filter((d) => d === ".claude" || d.startsWith(".claude-"))
      .sort()
      .map((d) => join(home, d))
      .filter((d) => isNetworkPath(join(d, "projects"), io) || existsSync(join(d, "projects")));
  } catch {
    return [];
  }
}

const real = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

const HISTORY_NEEDLES = ['"display":"/', "\\n/", "cmd-pallet", ":cli-skill-", "skill/", "command-name>"];

/**
 * Typed prompts of `history.jsonl`, for every session: the ledger drops a row that repeats a typed use of the
 * transcript. The store that owns a history file is the first claude dir that reaches it, so a shared (symlinked)
 * history is read once.
 */
export function claudeHistory(store: StoreRef, ledger: UseLedger, io?: MountIo): string | null {
  const own = dirname(store.root);
  const path = join(own, "history.jsonl");
  const where = (p: string) => networkTarget(p, io) ?? real(p);
  const history = where(path);
  if (!history) return null;
  const dirs = claudeDirs(dirname(own), io);
  const owner = dirs.find((d) => where(join(d, "history.jsonl")) === history);
  if (owner && owner !== own) return null;
  if (isNetworkPath(path, io)) throw new Error(NOT_READ);
  const events: StoredEvent[] = [];
  // Read whole every run: the file is small.
  const state = readNewLines(history, null, HISTORY_NEEDLES, (rec) => {
    const sessionId = asString(rec.sessionId);
    if (!sessionId) return;
    const refs = typed(rec.display);
    if (refs.length) toEvents(store, { sessionId, ts: toIso(rec.timestamp), project: useProject(asString(rec.project), io), refs }, events);
  });
  ledger.commitFile(history, state, events);
  // entries are appended in time order; typed prompts only, so this never dates the store (A3.1b)
  return firstTimestamp(history) ?? null;
}

/**
 * The days a store had a transcript (A3.1): the day of the mtime of every file seen, and once per file the day of
 * its first record.
 */
function transcriptDays(ledger: UseLedger) {
  const days = new Set<string>();
  const dated: string[] = [];
  return {
    seen(file: string, mtime: string): undefined {
      days.add(mtime.slice(0, 10));
      if (ledger.isDated(file)) return;
      try {
        const first = firstTimestamp(file);
        if (first) days.add(first.slice(0, 10));
        dated.push(file);
      } catch {
        // unreadable: the next run tries again; a read of the file reports it
      }
    },
    store: (agent: string, alias: string) => ledger.noteDays(agent, alias, days, dated),
  };
}

export const readClaude: StoreReader = (store, since, ledger, io) => {
  const days = transcriptDays(ledger);
  const scanned = scanStore(store, since, ledger, {
    files: () => collectJsonlFiles(store.root),
    needles: CLAUDE_NEEDLES,
    skip: CLAUDE_SKIP,
    seen: days.seen,
    open: (file) => ({
      record(rec) {
        const refs = claudeRefs(rec);
        if (!refs.length) return;
        return {
          sessionId: asString(rec.sessionId) ?? basename(file, ".jsonl"),
          ts: toIso(rec.timestamp),
          project: useProject(asString(rec.cwd), io),
          refs,
          uuid: asString(rec.uuid),
        };
      },
    }),
  });
  const failed = failures();
  let typedOldest: string | null = null;
  try {
    days.store(store.agent, store.alias);
    typedOldest = claudeHistory(store, ledger, io);
  } catch (error) {
    failed.add(error, "history.jsonl");
  }
  return { ...finishResult(store, ledger, scanned.failed ?? failed.value()), typedOldest };
};
