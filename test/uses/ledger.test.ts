/**
 * RED [U3]: the use ledger and the incremental JSONL reader. Modules: src/uses/{ledger,jsonl}.ts.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { USES_RULES_VERSION } from "../../src/uses/types";
import { ALL_TIME, at, load, pick, retag, sandbox, use, writeText } from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = sandbox()));
afterEach(() => done());

const dbPath = () => join(root, "state", "uses.sqlite");
const open = async () => (await load("uses/ledger")).openUseLedger(dbPath());
const STATE = { size: 120, offset: 120, head: "h1", tail: "t1", sessionId: "s1", cwd: "/nonexistent-oas/proj-alpha" };

describe("use ledger", () => {
  test("add twice -> 1 row; host is not part of the key; every other key field is", async () => {
    const ledger = await open();
    ledger.add([use()]);
    ledger.add([use(), use({ host: "bhd-main2" })]);
    expect(ledger.events(...ALL_TIME).length).toBe(1);
    ledger.add([
      use({ agent: "codex" }),
      use({ alias: "other" }),
      use({ sessionId: "s2" }),
      use({ ts: at(1) }),
      use({ kind: "skill" }),
      use({ name: "abw" }),
      use({ how: "typed" }),
    ]);
    expect(ledger.events(...ALL_TIME).length).toBe(8);
    ledger.close();
  });

  test("fields survive close and reopen; events() is bounded on both sides, inclusive", async () => {
    const one = use({ ts: at(1), loose: true, how: "typed", project: null });
    const two = use({ ts: at(2), name: "abw", kind: "skill", how: "read" });
    let ledger = await open();
    ledger.add([one, two, use({ ts: at(3), name: "later" })]);
    ledger.close();
    ledger = await open();
    expect(pick(ledger.events(at(1), at(2)))).toEqual(pick([one, two]));
    ledger.close();
  });

  test("events stay after the transcript file is deleted", async () => {
    const file = writeText(join(root, "t.jsonl"), "{}\n");
    let ledger = await open();
    ledger.commitFile(file, STATE, [use()]);
    ledger.close();
    unlinkSync(file);
    ledger = await open();
    expect(pick(ledger.events(...ALL_TIME))).toEqual(pick([use()]));
    ledger.close();
  });

  test("commitFile stores position and events; same rules version adds to the file", async () => {
    const file = join(root, "t.jsonl");
    let ledger = await open();
    expect(ledger.fileState(file)).toBeNull();
    ledger.commitFile(file, STATE, [use()]);
    ledger.close();
    ledger = await open();
    expect(ledger.fileState(file)).toEqual(STATE);
    const next = { ...STATE, size: 200, offset: 200, tail: "t2" };
    ledger.commitFile(file, next, [use({ ts: at(1) })]);
    expect(ledger.fileState(file)).toEqual(next);
    expect(ledger.events(...ALL_TIME).length).toBe(2);
    ledger.close();
  });

  test("other rules version -> fileState null and the old events of that file are replaced", async () => {
    const file = join(root, "t.jsonl");
    const other = join(root, "other.jsonl");
    let ledger = await open();
    ledger.commitFile(file, STATE, [use({ name: "stale-a" }), use({ name: "stale-b" })]);
    ledger.commitFile(other, STATE, [use({ sessionId: "s2", name: "untouched" })]);
    ledger.close();
    expect(retag(dbPath(), USES_RULES_VERSION, "uses-0")).toBeGreaterThan(0);

    ledger = await open();
    expect(ledger.fileState(file)).toBeNull();
    ledger.commitFile(file, STATE, [use({ name: "fresh" })]);
    expect(pick(ledger.events(...ALL_TIME)).map((e) => e.name)).toEqual(["fresh", "untouched"]);
    expect(ledger.fileState(file)).toEqual(STATE);
    ledger.close();
  });

  // A3.1: claude dates come from transcript days, so this rule is shown with another harness
  test("oldest: noteOldest keeps the smallest value per agent and alias", async () => {
    const ledger = await open();
    expect(ledger.oldest("codex", "main")).toBeNull();
    ledger.noteOldest("codex", "main", "2026-10-01T00:00:00.000Z");
    ledger.noteOldest("codex", "main", "2026-09-01T00:00:00.000Z");
    ledger.noteOldest("codex", "main", "2026-11-01T00:00:00.000Z");
    expect(ledger.oldest("codex", "main")).toBe("2026-09-01T00:00:00.000Z");
    expect(ledger.oldest("codex", "other")).toBeNull();
    ledger.add([use({ agent: "codex", ts: "2026-08-01T00:00:00.000Z" })]);
    expect(ledger.oldest("codex", "main")).toBe("2026-08-01T00:00:00.000Z");
    ledger.close();
  });

  test("dir 0700, file 0600, WAL", async () => {
    const ledger = await open();
    ledger.add([use()]);
    expect(statSync(join(root, "state")).mode & 0o777).toBe(0o700);
    expect(statSync(dbPath()).mode & 0o777).toBe(0o600);
    ledger.close();
    const db = new Database(dbPath());
    expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()!.journal_mode).toBe("wal");
    db.close();
  });

  test("2 processes add at once -> all rows", async () => {
    const module = join(import.meta.dir, "..", "..", "src", "uses", "ledger.ts");
    const script = `
      const [mod, db, session] = process.argv.slice(1);
      const { openUseLedger } = await import(mod);
      const ledger = openUseLedger(db);
      for (let i = 0; i < 150; i++) {
        ledger.add([{ host: "h", agent: "claude", alias: "main", sessionId: session, project: null, kind: "cmd",
          name: "spb-plan", how: "called", loose: false, ts: new Date(Date.parse("${at(0)}") + i * 1000).toISOString() }]);
      }
      ledger.close();`;
    const procs = ["p1", "p2"].map((s) =>
      Bun.spawn([process.execPath, "-e", script, module, dbPath(), s], { stdout: "pipe", stderr: "pipe" }),
    );
    const results = await Promise.all(procs.map(async (p) => ({ code: await p.exited, err: await new Response(p.stderr).text() })));
    expect(results).toEqual([{ code: 0, err: "" }, { code: 0, err: "" }]);
    const ledger = await open();
    expect(ledger.events(...ALL_TIME).length).toBe(300);
    ledger.close();
  });

  test("BN-141: USES_RULES_VERSION is uses-4 and persists/migrates loadCalls, loadMs, loadTokens", async () => {
    expect(USES_RULES_VERSION).toBe("uses-4");

    // Simulate an older uses-3 database without load_calls, load_ms, load_tokens columns.
    mkdirSync(dirname(dbPath()), { recursive: true });
    const legacyDb = new Database(dbPath(), { create: true });
    legacyDb.exec(`
      CREATE TABLE events (
        agent TEXT NOT NULL, alias TEXT NOT NULL, session_id TEXT NOT NULL, ts TEXT NOT NULL,
        kind TEXT NOT NULL, name TEXT NOT NULL, how TEXT NOT NULL, loose INTEGER NOT NULL,
        host TEXT NOT NULL, project TEXT, file TEXT, uuid TEXT,
        PRIMARY KEY (agent, alias, session_id, ts, kind, name, how)
      );
      CREATE TABLE files (
        path TEXT PRIMARY KEY, rules TEXT NOT NULL, size INTEGER NOT NULL, pos INTEGER NOT NULL,
        head TEXT NOT NULL, tail TEXT NOT NULL, session_id TEXT, cwd TEXT, ts TEXT, mtime REAL, born REAL
      );
      CREATE TABLE oldest (agent TEXT NOT NULL, alias TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (agent, alias));
      CREATE TABLE days (agent TEXT NOT NULL, alias TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (agent, alias, day));
      CREATE TABLE dated (path TEXT PRIMARY KEY);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta (key, value) VALUES ('rules', 'uses-3');
    `);
    legacyDb.close();

    let ledger = await open();
    const perfEvent = use({ ts: at(1), loadCalls: 3, loadMs: 1450, loadTokens: 600 } as any);
    ledger.add([perfEvent]);
    ledger.close();

    ledger = await open();
    const events = ledger.events(...ALL_TIME) as Array<ReturnType<typeof use> & { loadCalls?: number; loadMs?: number; loadTokens?: number }>;
    expect(events.length).toBe(1);
    expect(events[0].loadCalls).toBe(3);
    expect(events[0].loadMs).toBe(1450);
    expect(events[0].loadTokens).toBe(600);
    ledger.close();
  });
});

describe("readNewLines", () => {
  const line = (n: number, extra: Record<string, unknown> = {}) => JSON.stringify({ n, mark: "NEEDLE", ...extra });

  async function reader(file: string) {
    const { readNewLines } = await load("uses/jsonl");
    return (state: any, visit: (rec: any, st: any) => void = () => {}) => {
      const seen: number[] = [];
      const next = readNewLines(file, state, ["NEEDLE", "OTHER"], (rec: any, st: any) => {
        seen.push(rec.n);
        visit(rec, st);
      });
      return { seen, state: next };
    };
  }

  test("only lines with a needle are parsed; api-request-blob lines are skipped", async () => {
    const file = writeText(
      join(root, "a.jsonl"),
      [line(1), JSON.stringify({ n: 2 }), "NEEDLE not json", JSON.stringify({ n: 3, type: "api-request-blob", body: "NEEDLE" }), JSON.stringify({ n: 4, k: "OTHER" })].join("\n") + "\n",
    );
    const read = await reader(file);
    const first = read(null);
    expect(first.seen).toEqual([1, 4]);
    expect(first.state.offset).toBe(statSync(file).size);
    expect(first.state.size).toBe(statSync(file).size);
    expect(read(first.state).seen).toEqual([]);
  });

  test("a half-written last line is read once, when complete", async () => {
    const whole = line(2);
    const file = writeText(join(root, "a.jsonl"), `${line(1)}\n${whole.slice(0, 8)}`);
    const read = await reader(file);
    const first = read(null);
    expect(first.seen).toEqual([1]);
    expect(first.state.offset).toBe(line(1).length + 1);
    appendFileSync(file, `${whole.slice(8)}\n`);
    const second = read(first.state);
    expect(second.seen).toEqual([2]);
    expect(read(second.state).seen).toEqual([]);
  });

  test("an appended file is read from the offset and keeps sessionId and cwd", async () => {
    const file = writeText(join(root, "a.jsonl"), `${line(1, { cwd: "/nonexistent-oas/proj-alpha", sessionId: "s1" })}\n`);
    const read = await reader(file);
    const keep = (rec: any, st: any) => {
      if (rec.cwd) st.cwd = rec.cwd;
      if (rec.sessionId) st.sessionId = rec.sessionId;
    };
    const first = read(null, keep);
    expect(first.state).toMatchObject({ cwd: "/nonexistent-oas/proj-alpha", sessionId: "s1" });
    appendFileSync(file, `${line(2)}\n`);
    let during: unknown = null;
    const second = read(first.state, (_r, st) => (during = st.cwd));
    expect(second.seen).toEqual([2]);
    expect(during).toBe("/nonexistent-oas/proj-alpha");
    expect(second.state).toMatchObject({ cwd: "/nonexistent-oas/proj-alpha", sessionId: "s1" });
  });

  test("a changed head -> read from 0", async () => {
    const file = writeText(join(root, "a.jsonl"), `${line(1)}\n${line(2)}\n`);
    const read = await reader(file);
    const first = read(null);
    writeFileSync(file, `${line(7)}\n${line(8)}\n${line(9)}\n`);
    expect(read(first.state).seen).toEqual([7, 8, 9]);
  });

  test("changed bytes before the offset (same head) -> read from 0", async () => {
    const pad = `${JSON.stringify({ pad: "x".repeat(5000) })}\n`;
    const file = writeText(join(root, "a.jsonl"), `${pad}${line(1)}\n`);
    const read = await reader(file);
    const first = read(null);
    writeFileSync(file, `${pad}${line(5)}\n${line(6)}\n`);
    expect(read(first.state).seen).toEqual([5, 6]);
  });
});
