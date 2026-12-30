/** Own tables of the cost pass in the use ledger file (R9, R11): steps, threads, active days, request owners. */
import { Database } from "bun:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import {
  PERF_RULES_VERSION, type ActiveDay, type ListSum, type LoadStep, type PerfPayload, type ThreadMeta, type ThreadPerf, type ThreadSum,
} from "./perf-types";

/** One transcript file, or one session of a DB store (path = `<db>#<session id>`). */
export interface PerfUnit { path: string; size: number; mtimeMs: number }

export interface PerfLedger {
  /** Same size + mtime + PERF_RULES_VERSION: nothing to read. */
  known(unit: PerfUnit): boolean;
  /** Takes the ids that have no owner yet for `path`; returns the ids that another path owns. */
  claim(path: string, requestIds: string[]): Set<string>;
  /** Replaces every row of the unit in one transaction. `perf` null = a harness without a reader (active days only). */
  commit(unit: PerfUnit, meta: ThreadMeta, perf: ThreadPerf | null, days: Iterable<string>): void;
  /** R12. `active` holds distinct rows. */
  window(since: string, until: string): Omit<PerfPayload, "unread"> & { active: ActiveDay[] };
  close(): void;
}

/** Step fields in column order. */
const STEP = [
  "agent", "alias", "sessionId", "thread", "request", "ts", "target", "kind", "name", "route", "waitMs", "share", "calls",
  "chars", "ctx", "after",
] as const satisfies readonly (keyof LoadStep)[];
const GROUPS = ["cmd", "ref", "skill"] as const;
const SUMS = ["lines", "chars", "carried"] as const;
const SUM_COLUMNS = GROUPS.flatMap((g) => SUMS.map((s) => `${g}_${s}`));
const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(", ");
const marks = (n: number) => Array(n).fill("?").join(", ");

const TABLES = `
CREATE TABLE IF NOT EXISTS perf_files (n INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, rules TEXT, size INTEGER, mtime REAL);
CREATE TABLE IF NOT EXISTS perf_ids (id INTEGER PRIMARY KEY, file INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS perf_steps (file INTEGER NOT NULL, ${quoted(STEP)});
CREATE TABLE IF NOT EXISTS perf_threads (
  file INTEGER PRIMARY KEY, agent TEXT NOT NULL, alias TEXT NOT NULL, day TEXT, listed INTEGER, requests INTEGER, ${quoted(SUM_COLUMNS)}
);
CREATE TABLE IF NOT EXISTS perf_active (file INTEGER NOT NULL, agent TEXT NOT NULL, alias TEXT NOT NULL, session_id TEXT NOT NULL, day TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS perf_steps_file ON perf_steps (file);
CREATE INDEX IF NOT EXISTS perf_steps_ts ON perf_steps ("ts");
CREATE INDEX IF NOT EXISTS perf_active_file ON perf_active (file);
`;

/** 64 bits of sha1, signed: what an sqlite integer holds exactly. */
function hash(id: string): bigint {
  const digest = new Bun.CryptoHasher("sha1").update(id).digest();
  return new DataView(digest.buffer, digest.byteOffset).getBigInt64(0);
}

/** Switching to WAL can report SQLITE_BUSY at once, so the setup is retried (another `oas skills` may run). */
function setup(db: Database): void {
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec(TABLES);
      return;
    } catch (error) {
      if (attempt >= 100 || !/busy|locked/i.test((error as Error).message)) throw error;
      Bun.sleepSync(20);
    }
  }
}

export function openPerfLedger(path: string): PerfLedger {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path);
  setup(db);
  const write = <T>(fn: () => T): T => db.transaction(fn).immediate() as T;
  const q = {
    known: db.query<{ rules: string | null; size: number; mtime: number }, [string]>("SELECT rules, size, mtime FROM perf_files WHERE path = ?"),
    addFile: db.query("INSERT OR IGNORE INTO perf_files (path) VALUES (?)"),
    file: db.query<{ n: number }, [string]>("SELECT n FROM perf_files WHERE path = ?"),
    take: db.query("INSERT OR IGNORE INTO perf_ids (id, file) VALUES (?, ?)"),
    owner: db.query<{ file: number }, [bigint]>("SELECT file FROM perf_ids WHERE id = ?"),
    step: db.query(`INSERT INTO perf_steps (file, ${quoted(STEP)}) VALUES (${marks(STEP.length + 1)})`),
    thread: db.query(`INSERT INTO perf_threads VALUES (${marks(6 + SUM_COLUMNS.length)})`),
    active: db.query("INSERT INTO perf_active VALUES (?, ?, ?, ?, ?)"),
    clear: ["perf_steps", "perf_threads", "perf_active"].map((t) => db.query(`DELETE FROM ${t} WHERE file = ?`)),
  };
  const fileNumber = (file: string): number => {
    q.addFile.run(file);
    return q.file.get(file)!.n;
  };

  return {
    known(unit) {
      const r = q.known.get(unit.path);
      return !!r && r.rules === PERF_RULES_VERSION && r.size === unit.size && r.mtime === unit.mtimeMs;
    },
    claim(file, requestIds) {
      return write(() => {
        const n = fileNumber(file);
        const foreign = new Set<string>();
        for (const id of requestIds) {
          const key = hash(id);
          if (!q.take.run(key, n).changes && q.owner.get(key)!.file !== n) foreign.add(id);
        }
        return foreign;
      });
    },
    commit(unit, meta, perf, days) {
      write(() => {
        const n = fileNumber(unit.path);
        for (const del of q.clear) del.run(n);
        for (const s of perf?.steps ?? []) q.step.run(n, ...STEP.map((k) => s[k]));
        if (perf && perf.day !== null) {
          const sums = GROUPS.flatMap((g) => SUMS.map((s) => perf[g][s]));
          q.thread.run(n, meta.agent, meta.alias, perf.day, perf.listed ? 1 : 0, perf.requests, ...sums);
        }
        for (const day of new Set(days)) q.active.run(n, meta.agent, meta.alias, meta.sessionId, day);
        db.run("UPDATE perf_files SET rules = ?, size = ?, mtime = ? WHERE n = ?", [PERF_RULES_VERSION, unit.size, unit.mtimeMs, n]);
      });
    },
    window(since, until) {
      const days: [string, string] = [since.slice(0, 10), until.slice(0, 10)];
      const steps = db
        .query<LoadStep, [string, string]>(`SELECT ${quoted(STEP)} FROM perf_steps WHERE "ts" >= ? AND "ts" <= ? ORDER BY file, rowid`)
        .all(since, until);
      const summed = SUM_COLUMNS.map((c) => `sum("${c}") AS "${c}"`).join(", ");
      const threads = db
        .query<Record<string, number> & { agent: string; alias: string; day: string }, [string, string]>(
          `SELECT agent, alias, day, count(*) AS threads, sum(listed) AS listed, sum(requests) AS requests, ${summed}` +
            " FROM perf_threads WHERE day >= ? AND day <= ? GROUP BY agent, alias, day ORDER BY agent, alias, day",
        )
        .all(...days)
        .map((r): ThreadSum => {
          const sum = (g: string): ListSum => ({ lines: r[`${g}_lines`], chars: r[`${g}_chars`], carried: r[`${g}_carried`] });
          return {
            agent: r.agent, alias: r.alias, day: r.day, threads: r.threads, listed: r.listed, requests: r.requests,
            cmd: sum("cmd"), ref: sum("ref"), skill: sum("skill"),
          };
        });
      const active = db
        .query<[], [string, string]>("SELECT DISTINCT agent, alias, session_id, day FROM perf_active WHERE day >= ? AND day <= ?")
        .values(...days) as unknown as ActiveDay[];
      return { steps, threads, active };
    },
    close: () => db.close(),
  };
}
