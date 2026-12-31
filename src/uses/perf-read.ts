/** The cost pass over every local store: registry of readers + the common file loop (R9-R12). */
import { Database } from "bun:sqlite";
import { closeSync, openSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectJsonlFiles } from "../adapters/fs-utils";
import { asRecord, asString, tableColumns, toIso } from "../stats/extract/common";
import { eachLine } from "./jsonl";
import type { MountIo } from "./mounts";
import { openClaude } from "./perf-claude";
import { openCodex } from "./perf-codex";
import type { LineReader } from "./perf-facts";
import { openHermesSession } from "./perf-hermes";
import { openPerfLedger, type PerfLedger, type PerfUnit } from "./perf-ledger";
import { trackThread } from "./perf-track";
import type { OpenReader, PerfPayload } from "./perf-types";
import type { FoundStore } from "./readers";

/** A new harness = one reader file + one line here. hermes is read by session, see perf-hermes.ts. */
export const PERF_READERS: Record<string, OpenReader> = { claude: openClaude, codex: openCodex };

/** A reader of a harness without cost data: the days of the records and, for pi, the session id (R10). */
function daysOnly(agent: string, alias: string, sessionId: string, mtimeMs: number): LineReader {
  const days = new Set<string>();
  let id: string | null = null;
  return {
    raw(line) {
      const time = /"(?:timestamp|created_at)":\s*("[^"\\]+"|\d+)/.exec(line)?.[1];
      const iso = time && toIso(JSON.parse(time));
      if (iso) days.add(iso.slice(0, 10));
      return !(agent === "pi" && id === null && line.includes('"type":"session"'));
    },
    push: (rec) => void (rec.type === "session" && (id = asString(rec.id) ?? null)),
    end() {
      // a file without any time (grok) counts on the day it was written
      if (!days.size) days.add(new Date(mtimeMs).toISOString().slice(0, 10));
      return { meta: { agent, alias, sessionId: id ?? sessionId, thread: sessionId }, facts: [], days: [...days] };
    },
  };
}

interface Listing {
  files(root: string): string[];
  session(file: string): string;
}

/** JSONL harnesses without a reader: their files, and the session id that round 1 gives the uses of a file. */
const DAYS_ONLY: Record<string, Listing> = {
  pi: { files: collectJsonlFiles, session: (f) => basename(f, ".jsonl") },
  grok: {
    files: (root) => collectJsonlFiles(root).filter((f) => basename(f) === "chat_history.jsonl"),
    session: (f) => basename(dirname(f)),
  },
  antigravity: {
    files: (root) =>
      readdirSync(join(root, "brain")).map((sid) => join(root, "brain", sid, ".system_generated", "logs", "transcript_full.jsonl")),
    session: (f) => basename(dirname(dirname(dirname(f)))),
  },
};

interface Todo extends PerfUnit { store: FoundStore; born: number }

/** Every changed file of one store that is not older than the window. */
function changed(store: FoundStore, files: string[], sinceMs: number, ledger: PerfLedger, into: Todo[]): void {
  for (const path of files) {
    try {
      const st = statSync(path);
      if (st.mtimeMs < sinceMs) continue;
      const unit = { path, size: st.size, mtimeMs: st.mtimeMs };
      if (!ledger.known(unit)) into.push({ ...unit, store, born: st.birthtimeMs || st.mtimeMs });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** The strings of read lines are collected late: above this size the collector is run after a chunk. */
const RSS_LIMIT = 768 * 1024 * 1024;

/**
 * The complete lines of a file through a reader; a line is parsed only when the reader did not deal with it. Each
 * line is decoded on its own: a string of a whole chunk stays in memory much longer.
 */
function feed(path: string, size: number, reader: LineReader): void {
  const fd = openSync(path, "r");
  try {
    eachLine(fd, 0, size, (buf, length) => {
      for (let start = 0, end = buf.indexOf(10); end >= 0 && end < length; start = end + 1, end = buf.indexOf(10, start)) {
        if (reader.raw?.(buf.toString("latin1", start, end))) continue;
        let rec: unknown;
        try {
          rec = JSON.parse(buf.toString("utf8", start, end));
        } catch {
          continue;
        }
        const record = asRecord(rec);
        if (record) reader.push(record);
      }
      if (process.memoryUsage.rss() > RSS_LIMIT) Bun.gc(true);
    });
  } finally {
    closeSync(fd);
  }
}

/** Facts of one unit -> its rows, without the requests that another unit owns (R11). */
function keep(ledger: PerfLedger, unit: PerfUnit, reader: LineReader): void {
  const { meta, facts, days } = reader.end();
  const ids = facts.flatMap((f) => (f.t === "request" ? [f.id] : []));
  const foreign = ids.length ? ledger.claim(unit.path, ids) : new Set<string>();
  const perf = trackThread(meta, facts, foreign);
  // a copy starts with the days of its original: only its own count
  const own = foreign.size ? days.filter((d) => perf.day !== null && d >= perf.day) : days;
  ledger.commit(unit, meta, perf, own);
}

function openDb(path: string): Database {
  const db = new Database(path, { readonly: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/** Bytes and time of a database with its write log, and the window start: unchanged = not opened. */
function dbUnit(root: string, since: string): PerfUnit {
  let size = 0;
  let mtimeMs = 0;
  for (const path of [root, `${root}-wal`]) {
    try {
      const st = statSync(path);
      size += st.size;
      mtimeMs = Math.max(mtimeMs, st.mtimeMs);
    } catch (error) {
      if (path === root) throw error;
    }
  }
  return { path: root, size: size * 100_000 + Math.floor(Date.parse(since) / 86_400_000), mtimeMs };
}

function hermesDb(store: FoundStore, sinceMs: number, ledger: PerfLedger): void {
  const db = openDb(store.root);
  try {
    const columns = tableColumns(db, "sessions");
    const own = columns.has("system_prompt") ? "s.system_prompt" : "NULL";
    const shared = columns.has("system_prompt_hash") && tableColumns(db, "system_prompts").has("hash");
    const prompt = db.query<{ system_prompt: string | null }, [string]>(
      shared
        ? `SELECT coalesce(${own}, p.prompt) AS system_prompt FROM sessions s LEFT JOIN system_prompts p ON p.hash = s.system_prompt_hash WHERE s.id = ?`
        : `SELECT ${own} AS system_prompt FROM sessions s WHERE s.id = ?`,
    );
    const rows = db.query<Record<string, unknown>, [string]>(
      "SELECT id, role, content, tool_calls, tool_call_id, timestamp FROM messages WHERE session_id = ? ORDER BY id",
    );
    let broken: string | null = null;
    /** The list of a session; a damaged prompt table costs the list, not the loads. */
    const listText = (id: string): string | null => {
      try {
        return prompt.get(id)?.system_prompt ?? null;
      } catch (error) {
        broken ??= (error as Error).message.split("\n")[0];
        return null;
      }
    };
    const sessions = db
      .query<{ id: string; last: number; ts: number }, [number]>(
        "SELECT session_id AS id, max(id) AS last, max(timestamp) AS ts FROM messages GROUP BY session_id HAVING max(timestamp) >= ?",
      )
      .all(sinceMs / 1000);
    for (const s of sessions) {
      const unit = { path: `${store.root}#${s.id}`, size: s.last, mtimeMs: s.ts * 1000 };
      if (ledger.known(unit)) continue;
      const reader = openHermesSession(store, { id: s.id, system_prompt: listText(s.id) });
      for (const row of rows.iterate(s.id)) reader.push(row);
      keep(ledger, unit, reader);
    }
    if (broken) process.stderr.write(`oas skills: cost pass: ${store.agent}:${store.alias}: lists not read: ${broken}\n`);
  } finally {
    db.close();
  }
}

/** zcode / opencode: active days only, one query (R10). */
function partsDb(store: FoundStore, sinceMs: number, ledger: PerfLedger): void {
  const db = openDb(store.root);
  try {
    const sessions = db
      .query<{ id: string; last: number; days: string }, [number]>(
        "SELECT session_id AS id, max(time_created) AS last," +
          " group_concat(DISTINCT strftime('%Y-%m-%d', time_created / 1000, 'unixepoch')) AS days" +
          " FROM message WHERE time_created >= ? GROUP BY session_id",
      )
      .all(sinceMs);
    for (const s of sessions) {
      const days = s.days.split(",");
      const unit = { path: `${store.root}#${s.id}`, size: days.length, mtimeMs: s.last };
      if (!ledger.known(unit)) ledger.commit(unit, { agent: store.agent, alias: store.alias, sessionId: s.id, thread: s.id }, null, days);
    }
  } finally {
    db.close();
  }
}

function readDb(store: FoundStore, since: string, ledger: PerfLedger): void {
  // taken before the read: a write during the read makes the next run read again
  const unit = dbUnit(store.root, since);
  if (ledger.known(unit)) return;
  if (store.agent === "hermes") hermesDb(store, Date.parse(since), ledger);
  else partsDb(store, Date.parse(since), ledger);
  ledger.commit(unit, { agent: store.agent, alias: store.alias, sessionId: "", thread: "" }, null, []);
}

/** Reads what changed into the ledger at `ledgerPath` and returns the window. A store with `network` is never opened. */
export function collectPerf(
  stores: FoundStore[],
  window: { since: string; until: string },
  ledgerPath: string,
  _io?: MountIo,
): PerfPayload {
  const ledger = openPerfLedger(ledgerPath);
  const unread = new Set<string>();
  const failed = (store: FoundStore, error: unknown) => {
    const source = `${store.agent}:${store.alias}`;
    if (!unread.has(source)) process.stderr.write(`oas skills: cost pass: ${source}: ${(error as Error).message.split("\n")[0]}\n`);
    unread.add(source);
  };
  try {
    const sinceMs = Date.parse(window.since);
    const files: Todo[] = [];
    for (const store of stores) {
      if (store.network) {
        unread.add(`${store.agent}:${store.alias}`);
        continue;
      }
      try {
        if (PERF_READERS[store.agent]) changed(store, collectJsonlFiles(store.root), sinceMs, ledger, files);
        else if (DAYS_ONLY[store.agent]) changed(store, DAYS_ONLY[store.agent].files(store.root), sinceMs, ledger, files);
        else readDb(store, window.since, ledger);
      } catch (error) {
        failed(store, error);
      }
    }
    // R11: the file that was born first owns the requests that copies share
    files.sort((a, b) => a.born - b.born || (a.path < b.path ? -1 : 1));
    for (const file of files) {
      const { store, path, size, mtimeMs } = file;
      try {
        const reader =
          (PERF_READERS[store.agent]?.(path, store) as LineReader | undefined) ??
          daysOnly(store.agent, store.alias, DAYS_ONLY[store.agent].session(path), mtimeMs);
        feed(path, size, reader);
        keep(ledger, { path, size, mtimeMs }, reader);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(store, error);
      }
    }
    return { ...ledger.window(window.since, window.until), unread: [...unread].sort() };
  } finally {
    ledger.close();
  }
}
