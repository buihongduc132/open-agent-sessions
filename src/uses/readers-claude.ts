/**
 * Reader of the claude stores (plan B5): transcripts (tool calls, hook context, typed and queued prompts) and the
 * `history.jsonl` beside a store, for sessions whose transcript is deleted.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectJsonlFiles } from "../adapters/fs-utils";
import { asRecord, asString, toIso } from "../stats/extract/common";
import { resolveProject } from "../stats/project";
import { detectToolUse } from "./detect";
import { readNewLines } from "./jsonl";
import type { StoredEvent, UseLedger } from "./ledger";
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
function claudeDirs(home: string): string[] {
  try {
    return readdirSync(home)
      .filter((d) => d === ".claude" || d.startsWith(".claude-"))
      .sort()
      .map((d) => join(home, d))
      .filter((d) => existsSync(join(d, "projects")));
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
function claudeHistory(store: StoreRef, ledger: UseLedger): void {
  const own = dirname(store.root);
  const history = real(join(own, "history.jsonl"));
  if (!history) return;
  const dirs = claudeDirs(dirname(own));
  const owner = dirs.find((d) => real(join(d, "history.jsonl")) === history);
  if (owner && owner !== own) return;
  const events: StoredEvent[] = [];
  // Read whole every run: the file is small.
  const state = readNewLines(history, null, HISTORY_NEEDLES, (rec) => {
    const sessionId = asString(rec.sessionId);
    if (!sessionId) return;
    const refs = typed(rec.display);
    if (refs.length) toEvents(store, { sessionId, ts: toIso(rec.timestamp), project: resolveProject(asString(rec.project)), refs }, events);
  });
  const first = firstTimestamp(history);
  if (first) ledger.noteOldest(store.agent, store.alias, first);
  ledger.commitFile(history, state, events);
}

export const readClaude: StoreReader = (store, since, ledger) => {
  const scanned = scanStore(store, since, ledger, {
    files: () => collectJsonlFiles(store.root),
    needles: CLAUDE_NEEDLES,
    skip: CLAUDE_SKIP,
    open: (file) => ({
      record(rec) {
        const refs = claudeRefs(rec);
        if (!refs.length) return;
        return {
          sessionId: asString(rec.sessionId) ?? basename(file, ".jsonl"),
          ts: toIso(rec.timestamp),
          project: resolveProject(asString(rec.cwd)),
          refs,
          uuid: asString(rec.uuid),
        };
      },
    }),
  });
  const failed = failures();
  try {
    claudeHistory(store, ledger);
  } catch (error) {
    failed.add(error, "history.jsonl");
  }
  return finishResult(store, ledger, scanned.failed ?? failed.value());
};
