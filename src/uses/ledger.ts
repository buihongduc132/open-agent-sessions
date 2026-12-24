/**
 * The use ledger: every detected use, kept after the transcript is deleted. bun:sqlite, mode 0600, WAL.
 * A file / store whose stored rules version differs is read again and its events are replaced.
 */
import { Database } from "bun:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FileState } from "./jsonl";
import { USES_RULES_VERSION, type ItemKind, type UseEvent, type UseHow } from "./types";

export interface UseLedger {
  add(events: UseEvent[]): void;
  /** Read position and events of one transcript file, in one transaction. */
  commitFile(path: string, state: FileState, events: UseEvent[]): void;
  /** Same for a DB store: on a rules change only the events of `sessions` (still in the DB) are replaced. */
  commitStore(path: string, state: FileState, events: UseEvent[], sessions: Iterable<string>): void;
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

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  agent TEXT NOT NULL, alias TEXT NOT NULL, session_id TEXT NOT NULL, ts TEXT NOT NULL,
  kind TEXT NOT NULL, name TEXT NOT NULL, how TEXT NOT NULL, loose INTEGER NOT NULL,
  host TEXT NOT NULL, project TEXT, file TEXT,
  PRIMARY KEY (agent, alias, session_id, ts, kind, name, how)
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_file ON events (file);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, rules TEXT NOT NULL, size INTEGER NOT NULL, pos INTEGER NOT NULL,
  head TEXT NOT NULL, tail TEXT NOT NULL, session_id TEXT, cwd TEXT, ts TEXT, mtime REAL
);
CREATE TABLE IF NOT EXISTS oldest (agent TEXT NOT NULL, alias TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (agent, alias));
`;

/** Switching to WAL can report SQLITE_BUSY at once, so the setup is retried. */
function setup(db: Database): void {
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec(SCHEMA);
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
    "INSERT INTO events (agent, alias, session_id, ts, kind, name, how, loose, host, project, file)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" +
      " ON CONFLICT (agent, alias, session_id, ts, kind, name, how) DO UPDATE SET loose = excluded.loose" +
      " WHERE excluded.loose > events.loose",
  );
  const insertAll = (events: UseEvent[], file: string | null) => {
    for (const e of events) {
      insert.run(e.agent, e.alias, e.sessionId, e.ts, e.kind, e.name, e.how, e.loose ? 1 : 0, e.host, e.project, file);
    }
  };
  const stored = (file: string) => db.query<{ rules: string }, [string]>("SELECT rules FROM files WHERE path = ?").get(file);
  const saveState = (file: string, s: FileState) =>
    db.run("INSERT OR REPLACE INTO files (path, rules, size, pos, head, tail, session_id, cwd, ts, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      file, USES_RULES_VERSION, s.size, s.offset, s.head, s.tail, s.sessionId, s.cwd, s.ts ?? null, s.mtimeMs ?? null,
    ]);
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
        .query<EventRow, [string, string]>(
          "SELECT agent, alias, session_id, ts, kind, name, how, loose, host, project FROM events" +
            " WHERE ts >= ? AND ts <= ? ORDER BY ts, agent, alias, session_id, kind, name, how",
        )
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
