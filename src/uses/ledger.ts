/**
 * The use ledger: every detected use, kept after the transcript is deleted. bun:sqlite, mode 0600, WAL.
 * A file / store whose stored rules version differs is read again and its events are replaced.
 */
import { Database } from "bun:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FileState } from "./jsonl";
import { USES_RULES_VERSION, type ItemKind, type UseEvent, type UseHow } from "./types";

/** A use as a reader hands it over; `uuid` stays inside the ledger. */
export type StoredEvent = UseEvent & { uuid?: string };

export interface UseLedger {
  add(events: StoredEvent[]): void;
  /** Read position and events of one transcript file, in one transaction. */
  commitFile(path: string, state: FileState, events: StoredEvent[]): void;
  /** Same for a DB store: on a rules change only the events of `sessions` (still in the DB) are replaced. */
  commitStore(path: string, state: FileState, events: StoredEvent[], sessions: Iterable<string>): void;
  /** null = never read, or read with other rules. */
  fileState(path: string): FileState | null;
  events(since: string, until: string): UseEvent[];
  oldest(agent: string, alias: string): string | null;
  noteOldest(agent: string, alias: string, iso: string): void;
  close(): void;
}

export function defaultUsesPath(home: string = process.env.HOME || homedir()): string {
  return join(home, ".local", "share", "oas", "uses.sqlite");
}

const TABLES = `
CREATE TABLE IF NOT EXISTS events (
  agent TEXT NOT NULL, alias TEXT NOT NULL, session_id TEXT NOT NULL, ts TEXT NOT NULL,
  kind TEXT NOT NULL, name TEXT NOT NULL, how TEXT NOT NULL, loose INTEGER NOT NULL,
  host TEXT NOT NULL, project TEXT, file TEXT, uuid TEXT,
  PRIMARY KEY (agent, alias, session_id, ts, kind, name, how)
);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, rules TEXT NOT NULL, size INTEGER NOT NULL, pos INTEGER NOT NULL,
  head TEXT NOT NULL, tail TEXT NOT NULL, session_id TEXT, cwd TEXT, ts TEXT, mtime REAL, born REAL
);
CREATE TABLE IF NOT EXISTS oldest (agent TEXT NOT NULL, alias TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (agent, alias));
`;

/** Columns that a ledger of an earlier version does not have yet. */
const ADDED = [["events", "uuid", "TEXT"], ["files", "mtime", "REAL"], ["files", "born", "REAL"]] as const;

const INDEXES = `
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_file ON events (file);
CREATE INDEX IF NOT EXISTS events_session ON events (session_id, name);
CREATE INDEX IF NOT EXISTS events_uuid ON events (uuid) WHERE uuid IS NOT NULL;
`;

function addColumns(db: Database): void {
  for (const [table, column, type] of ADDED) {
    const has = () => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (has()) continue;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    } catch (error) {
      if (!has()) throw error; // another process added it meanwhile
    }
  }
}

/** `history.jsonl` repeats what a transcript holds: its row counts only when no other file has that typed use. */
const HISTORY = "'%/history.jsonl'";
/** A forked claude session starts with copies of records (same uuid): the file that was born first keeps them. */
const EVENTS_SQL = `
SELECT e.agent, e.alias, e.session_id, e.ts, e.kind, e.name, e.how, e.loose, e.host, e.project
FROM events e LEFT JOIN files f ON f.path = e.file
WHERE e.ts >= ? AND e.ts <= ?
  AND NOT (e.how = 'typed' AND coalesce(e.file, '') LIKE ${HISTORY} AND EXISTS (
    SELECT 1 FROM events o WHERE o.session_id = e.session_id AND o.name = e.name AND o.agent = e.agent
      AND o.how = 'typed' AND (o.file IS NULL OR o.file NOT LIKE ${HISTORY})))
  AND NOT (e.agent = 'claude' AND e.uuid IS NOT NULL AND EXISTS (
    SELECT 1 FROM events o LEFT JOIN files g ON g.path = o.file
    WHERE o.uuid = e.uuid AND o.agent = e.agent AND o.kind = e.kind AND o.name = e.name AND o.how = e.how
      AND o.session_id <> e.session_id
      AND (coalesce(g.born, 9e18), o.session_id) < (coalesce(f.born, 9e18), e.session_id)))
ORDER BY e.ts, e.agent, e.alias, e.session_id, e.kind, e.name, e.how`;

/** File birth time in ms; null when the file system does not keep it or the file is gone. */
function birthTime(path: string): number | null {
  try {
    return statSync(path).birthtimeMs || null;
  } catch {
    return null;
  }
}

/** Switching to WAL can report SQLITE_BUSY at once, so the setup is retried. */
function setup(db: Database): void {
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec(TABLES);
      addColumns(db);
      db.exec(INDEXES);
      return;
    } catch (error) {
      if (attempt >= 100 || !/busy|locked/i.test((error as Error).message)) throw error;
      Bun.sleepSync(20);
    }
  }
}

interface EventRow {
  agent: string;
  alias: string;
  session_id: string;
  ts: string;
  kind: string;
  name: string;
  how: string;
  loose: number;
  host: string;
  project: string | null;
}

export function openUseLedger(path: string = defaultUsesPath()): UseLedger {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path);
  setup(db);

  const insert = db.query(
    "INSERT INTO events (agent, alias, session_id, ts, kind, name, how, loose, host, project, file, uuid)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" +
      " ON CONFLICT (agent, alias, session_id, ts, kind, name, how) DO UPDATE SET loose = excluded.loose" +
      " WHERE excluded.loose > events.loose",
  );
  const insertAll = (events: StoredEvent[], file: string | null) => {
    for (const e of events) {
      insert.run(e.agent, e.alias, e.sessionId, e.ts, e.kind, e.name, e.how, e.loose ? 1 : 0, e.host, e.project, file, e.uuid ?? null);
    }
  };
  const stored = (file: string) => db.query<{ rules: string }, [string]>("SELECT rules FROM files WHERE path = ?").get(file);
  // `born` is the birth time at the first commit: a later rewrite of the file does not change it
  const saveState = (file: string, s: FileState) =>
    db.run(
      "INSERT INTO files (path, rules, size, pos, head, tail, session_id, cwd, ts, mtime, born) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" +
        " ON CONFLICT (path) DO UPDATE SET rules = excluded.rules, size = excluded.size, pos = excluded.pos, head = excluded.head," +
        " tail = excluded.tail, session_id = excluded.session_id, cwd = excluded.cwd, ts = excluded.ts, mtime = excluded.mtime," +
        " born = coalesce(files.born, excluded.born)",
      [file, USES_RULES_VERSION, s.size, s.offset, s.head, s.tail, s.sessionId, s.cwd, s.ts ?? null, s.mtimeMs ?? null, birthTime(file)],
    );
  const write = (fn: () => void) => db.transaction(fn).immediate();

  return {
    add: (events) => void (events.length && write(() => insertAll(events, null))),
    commitFile(file, state, events) {
      write(() => {
        const old = stored(file);
        if (old && old.rules !== USES_RULES_VERSION) db.run("DELETE FROM events WHERE file = ?", [file]);
        insertAll(events, file);
        saveState(file, state);
      });
    },
    commitStore(file, state, events, sessions) {
      write(() => {
        const old = stored(file);
        if (old && old.rules !== USES_RULES_VERSION) {
          const del = db.query("DELETE FROM events WHERE file = ? AND session_id = ?");
          for (const id of sessions) del.run(file, id);
        }
        insertAll(events, file);
        saveState(file, state);
      });
    },
    fileState(file) {
      const r = db
        .query<
          { rules: string; size: number; pos: number; head: string; tail: string; session_id: string | null; cwd: string | null; ts: string | null; mtime: number | null },
          [string]
        >(
          "SELECT rules, size, pos, head, tail, session_id, cwd, ts, mtime FROM files WHERE path = ?",
        )
        .get(file);
      if (!r || r.rules !== USES_RULES_VERSION) return null;
      const state: FileState = { size: r.size, offset: r.pos, head: r.head, tail: r.tail, sessionId: r.session_id, cwd: r.cwd };
      if (r.ts !== null) state.ts = r.ts;
      if (r.mtime !== null) state.mtimeMs = r.mtime;
      return state;
    },
    events(since, until) {
      return db
        .query<EventRow, [string, string]>(EVENTS_SQL)
        .all(since, until)
        .map((r) => ({
          host: r.host,
          agent: r.agent,
          alias: r.alias,
          sessionId: r.session_id,
          ts: r.ts,
          project: r.project,
          kind: r.kind as ItemKind | "any",
          name: r.name,
          how: r.how as UseHow,
          loose: r.loose === 1,
        }));
    },
    oldest(agent, alias) {
      const noted = db.query<{ ts: string }, [string, string]>("SELECT ts FROM oldest WHERE agent = ? AND alias = ?").get(agent, alias)?.ts;
      const first = db
        .query<{ ts: string | null }, [string, string]>("SELECT MIN(ts) AS ts FROM events WHERE agent = ? AND alias = ?")
        .get(agent, alias)?.ts;
      const both = [noted, first].filter((v): v is string => !!v).sort();
      return both[0] ?? null;
    },
    noteOldest(agent, alias, iso) {
      const old = db.query<{ ts: string }, [string, string]>("SELECT ts FROM oldest WHERE agent = ? AND alias = ?").get(agent, alias)?.ts;
      if (old !== undefined && old <= iso) return;
      db.run(
        "INSERT INTO oldest (agent, alias, ts) VALUES (?, ?, ?) ON CONFLICT (agent, alias) DO UPDATE SET ts = min(ts, excluded.ts)",
        [agent, alias, iso],
      );
    },
    close: () => db.close(),
  };
}
