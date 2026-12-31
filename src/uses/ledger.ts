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
  /** Start of proven evidence: claude = from its transcript days, else the oldest noted time or event. */
  oldest(agent: string, alias: string): string | null;
  /** True once the first record of this transcript is in the days. */
  isDated(path: string): boolean;
  noteDays(agent: string, alias: string, days: Iterable<string>, dated: Iterable<string>): void;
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
  load_calls INTEGER, load_ms INTEGER, load_tokens INTEGER,
  PRIMARY KEY (agent, alias, session_id, ts, kind, name, how)
);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, rules TEXT NOT NULL, size INTEGER NOT NULL, pos INTEGER NOT NULL,
  head TEXT NOT NULL, tail TEXT NOT NULL, session_id TEXT, cwd TEXT, ts TEXT, mtime REAL, born REAL
);
CREATE TABLE IF NOT EXISTS oldest (agent TEXT NOT NULL, alias TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (agent, alias));
CREATE TABLE IF NOT EXISTS days (agent TEXT NOT NULL, alias TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (agent, alias, day));
CREATE TABLE IF NOT EXISTS dated (path TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Columns that a ledger of an earlier version does not have yet. */
const ADDED = [
  ["events", "uuid", "TEXT"],
  ["events", "load_calls", "INTEGER"],
  ["events", "load_ms", "INTEGER"],
  ["events", "load_tokens", "INTEGER"],
  ["files", "mtime", "REAL"],
  ["files", "born", "REAL"],
] as const;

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
SELECT e.agent, e.alias, e.session_id, e.ts, e.kind, e.name, e.how, e.loose, e.host, e.project,
       e.load_calls, e.load_ms, e.load_tokens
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

/** A hole of more days than this between two transcript days ends the run of proven evidence. */
const RUN_GAP_DAYS = 7;

/** First day of the last run of days in which no two neighbours are more than RUN_GAP_DAYS apart. */
function runStart(days: string[]): string | null {
  let start: string | null = null;
  for (let i = days.length - 1; i >= 0; i--) {
    if (start && (Date.parse(start) - Date.parse(days[i])) / 86_400_000 > RUN_GAP_DAYS) break;
    start = days[i];
  }
  return start && `${start}T00:00:00.000Z`;
}

/** Another rules version: the stored oldest dates are of the old rules, the readers note them again (A3.1c). */
function checkRules(db: Database): void {
  db.transaction(() => {
    const row = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'rules'").get();
    if (row?.value === USES_RULES_VERSION) return;
    db.run("DELETE FROM oldest");
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('rules', ?)", [USES_RULES_VERSION]);
  }).immediate();
}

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
      checkRules(db);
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
  load_calls: number | null;
  load_ms: number | null;
  load_tokens: number | null;
}

export function openUseLedger(path: string = defaultUsesPath()): UseLedger {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path);
  setup(db);

  const insert = db.query(
    "INSERT INTO events (agent, alias, session_id, ts, kind, name, how, loose, host, project, file, uuid, load_calls, load_ms, load_tokens)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" +
      " ON CONFLICT (agent, alias, session_id, ts, kind, name, how) DO UPDATE SET" +
      " loose = max(events.loose, excluded.loose)," +
      " load_calls = coalesce(excluded.load_calls, events.load_calls)," +
      " load_ms = coalesce(excluded.load_ms, events.load_ms)," +
      " load_tokens = coalesce(excluded.load_tokens, events.load_tokens)" +
      " WHERE excluded.loose > events.loose OR excluded.load_calls IS NOT NULL OR excluded.load_ms IS NOT NULL OR excluded.load_tokens IS NOT NULL",
  );
  const insertAll = (events: StoredEvent[], file: string | null) => {
    for (const e of events) {
      insert.run(
        e.agent, e.alias, e.sessionId, e.ts, e.kind, e.name, e.how, e.loose ? 1 : 0, e.host, e.project, file, e.uuid ?? null,
        e.loadCalls ?? null, e.loadMs ?? null, e.loadTokens ?? null,
      );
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
        .map((r) => {
          const ev: UseEvent = {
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
          };
          if (r.load_calls !== null) ev.loadCalls = r.load_calls;
          if (r.load_ms !== null) ev.loadMs = r.load_ms;
          if (r.load_tokens !== null) ev.loadTokens = r.load_tokens;
          return ev;
        });
    },
    isDated: (path) => db.query("SELECT 1 FROM dated WHERE path = ?").get(path) !== null,
    noteDays(agent, alias, days, dated) {
      write(() => {
        const day = db.query("INSERT OR IGNORE INTO days (agent, alias, day) VALUES (?, ?, ?)");
        for (const d of days) day.run(agent, alias, d);
        const path = db.query("INSERT OR IGNORE INTO dated (path) VALUES (?)");
        for (const p of dated) path.run(p);
      });
    },
    oldest(agent, alias) {
      if (agent === "claude") {
        const rows = db.query<{ day: string }, [string, string]>("SELECT day FROM days WHERE agent = ? AND alias = ? ORDER BY day").all(agent, alias);
        return runStart(rows.map((r) => r.day));
      }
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
