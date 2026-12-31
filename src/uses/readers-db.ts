/**
 * Readers of the SQLite stores (plan B5): hermes, zcode, opencode. Each run reads the rows written since the last one.
 * State of a DB store: `offset` = watermark of the last row read, `size` = the oldest `since` covered so far.
 */
import { Database } from "bun:sqlite";
import { asRecord, asString, tableColumns, toIso } from "../stats/extract/common";
import { detectToolUse } from "./detect";
import type { FileState } from "./jsonl";
import type { UseLedger } from "./ledger";
import { useProject } from "./mounts";
import { failures, finishResult, injected, toEvents, typed, type StoreReader } from "./readers-jsonl";
import type { StoreRef, UseEvent, UseRef } from "./types";

interface Scan {
  /** Ids of the sessions still in the DB. */
  sessions: string[];
  oldest: string | undefined;
  /** Highest watermark in the DB now. */
  newest: number;
  /** Push the uses of rows past `watermark` and not older than `sinceMs`; returns the new watermark. */
  rows(watermark: number, sinceMs: number, events: UseEvent[]): number;
}

function readDb(store: StoreRef, since: string, ledger: UseLedger, scan: (db: Database) => Scan): ReturnType<StoreReader> {
  const failed = failures();
  let db: Database | null = null;
  try {
    db = new Database(store.root, { readonly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    const s = scan(db);
    const prev = ledger.fileState(store.root);
    const sinceMs = Date.parse(since);
    // an earlier `since` than before, or a DB that was replaced: read from the start
    const resume = prev && sinceMs >= prev.size && prev.offset <= s.newest;
    const events: UseEvent[] = [];
    const watermark = s.rows(resume ? prev.offset : 0, sinceMs, events);
    const state: FileState = {
      size: resume ? prev.size : sinceMs,
      offset: watermark,
      head: "",
      tail: "",
      sessionId: null,
      cwd: null,
    };
    if (!prev || events.length || state.offset !== prev.offset || state.size !== prev.size) {
      ledger.commitStore(store.root, state, events, s.sessions);
    }
    if (s.oldest) ledger.noteOldest(store.agent, store.alias, s.oldest);
  } catch (error) {
    failed.add(error, store.root);
  } finally {
    db?.close();
  }
  return finishResult(store, ledger, failed.value());
}

function parse(data: unknown): unknown {
  if (typeof data !== "string") return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- hermes

/** The tool calls of the `tool_calls` column of one assistant row. */
export function hermesCalls(toolCalls: unknown): { id: string | undefined; name: string; args: unknown }[] {
  const calls = parse(toolCalls);
  return (Array.isArray(calls) ? calls : []).flatMap((call) => {
    const c = asRecord(call);
    const fn = asRecord(c?.function);
    const name = asString(fn?.name);
    return name ? [{ id: asString(c!.id) ?? asString(c!.call_id), name, args: fn!.arguments }] : [];
  });
}

interface HermesRow {
  id: number;
  session_id: string;
  role: string;
  content: string | null;
  tool_calls: string | null;
  timestamp: number;
}

export const readHermes: StoreReader = (store, since, ledger, io) =>
  readDb(store, since, ledger, (db) => {
    const cols = tableColumns(db, "sessions");
    const pick = (c: string) => (cols.has(c) ? c : `NULL AS ${c}`);
    const sessions = new Map(
      db
        .query<{ id: string; cwd: string | null; source: string | null }, []>(`SELECT id, ${pick("cwd")}, ${pick("source")} FROM sessions`)
        .all()
        .map((r) => [r.id, r]),
    );
    const bounds = db
      .query<{ first: number | null; last: number | null }, []>("SELECT MIN(timestamp) AS first, MAX(id) AS last FROM messages")
      .get()!;
    return {
      sessions: [...sessions.keys()],
      oldest: toIso(bounds.first),
      newest: bounds.last ?? 0,
      rows(watermark, sinceMs, events) {
        const query = db.query<HermesRow, [number, number]>(
          "SELECT id, session_id, role, CASE WHEN role = 'user' THEN content END AS content, tool_calls, timestamp FROM messages" +
            " WHERE id > ? AND timestamp >= ? AND (role = 'user' OR (role = 'assistant' AND tool_calls IS NOT NULL))",
        );
        for (const r of query.iterate(watermark, sinceMs / 1000)) {
          const session = sessions.get(r.session_id);
          let refs: UseRef[] = [];
          if (r.role === "user") {
            // the text of a sub-agent session is its brief (D7)
            if (session?.source !== "subagent" && r.content) refs = [...typed(r.content), ...injected(r.content)];
          } else {
            for (const call of hermesCalls(r.tool_calls)) refs.push(...detectToolUse(call.name, call.args));
          }
          if (refs.length) {
            toEvents(store, { sessionId: r.session_id, ts: toIso(r.timestamp), project: useProject(session?.cwd, io), refs }, events);
          }
        }
        return bounds.last ?? 0;
      },
    };
  });

// ---------------------------------------------------------------- zcode / opencode (message + part tables)

interface PartRow {
  session_id: string;
  time_created: number;
  role: string | null;
  data: string;
}

function partRefs(part: Record<string, unknown>, role: string | null, child: boolean): UseRef[] {
  if (part.type === "tool") {
    const tool = asString(part.tool);
    return tool ? detectToolUse(tool, asRecord(part.state)?.input) : [];
  }
  if (part.type !== "text" || role !== "user" || child || part.ignored) return [];
  // synthetic parts are written by the harness: only an inject-hook block counts there
  return part.synthetic ? injected(part.text) : [...typed(part.text), ...injected(part.text)];
}

const readParts: StoreReader = (store, since, ledger, io) =>
  readDb(store, since, ledger, (db) => {
    const cols = tableColumns(db, "session");
    const pick = (c: string) => (cols.has(c) ? c : `NULL AS ${c}`);
    const sessions = new Map(
      db
        .query<{ id: string; directory: string | null; parent_id: string | null }, []>(
          `SELECT id, ${pick("directory")}, ${pick("parent_id")} FROM session`,
        )
        .all()
        .map((r) => [r.id, r]),
    );
    const bounds = db
      .query<{ first: number | null; last: number | null }, []>("SELECT MIN(time_created) AS first, MAX(time_updated) AS last FROM part")
      .get()!;
    return {
      sessions: [...sessions.keys()],
      oldest: toIso(bounds.first),
      newest: bounds.last ?? 0,
      rows(watermark, sinceMs, events) {
        // by update time: a tool part gets its input after it is inserted
        const query = db.query<PartRow, [number, number]>(
          "SELECT p.session_id, p.time_created, json_extract(m.data, '$.role') AS role, p.data FROM part p" +
            " JOIN message m ON m.id = p.message_id WHERE p.time_updated >= ? AND p.time_created >= ?" +
            " AND (instr(p.data, '\"tool\"') OR instr(p.data, '\"text\"'))",
        );
        for (const r of query.iterate(watermark, sinceMs)) {
          const part = asRecord(parse(r.data));
          if (!part) continue;
          const session = sessions.get(r.session_id);
          const refs = partRefs(part, r.role, !!session?.parent_id);
          if (refs.length) {
            toEvents(store, { sessionId: r.session_id, ts: toIso(r.time_created), project: useProject(session?.directory, io), refs }, events);
          }
        }
        return bounds.last ?? 0;
      },
    };
  });

export const readZcode: StoreReader = readParts;
export const readOpencode: StoreReader = readParts;
