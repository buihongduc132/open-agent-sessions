/**
 * RED: plan Amendment A2, reader and ledger rules A2.3, A2.5, A2.6, A2.6b, A2.8.
 * Modules: src/uses/{readers,ledger,collect}.ts.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RefKind, StoreRef, UseEvent, UseHow } from "../../../src/uses/types";
import {
  ALL_TIME, WINDOW, at, cmdPath, load, markerBlock, pick, sandbox, skillPath, touch, use, writeJsonl, writeText,
  type Picked,
} from "../fixtures";
import {
  CLAUDE_SID, claudeHook, claudeProjectDir, claudeTool, claudeUser, codexLine, historyEntry, slashCommand,
} from "../stores";

let root: string;
let home: string;
let done: () => void;
beforeEach(() => ({ root, home, done } = sandbox()));
afterEach(() => done());

const ledgerPath = () => join(root, "uses.sqlite");
const open = async (path = ledgerPath()) => (await load("uses/ledger")).openUseLedger(path);
async function read(store: StoreRef, ledger: unknown) {
  const { READERS } = await load("uses/readers");
  return READERS[store.agent](store, WINDOW.since, ledger) as { oldest: string | null; failed: string | null };
}
const events = (ledger: any): Picked[] => pick(ledger.events(...ALL_TIME));
const who = (ledger: any) => events(ledger).map((e) => [e.sessionId, e.name, e.how]);

const claudeStore = (alias: "main" | "clipwx"): StoreRef => {
  const projects = join(home, alias === "main" ? ".claude" : `.claude-${alias}`, "projects");
  mkdirSync(projects, { recursive: true });
  return { agent: "claude", alias, root: projects };
};
/** Write one transcript; the mtime lies inside the window (the birth time stays the real one). */
const transcript = (store: StoreRef, sid: string, records: unknown[]): string =>
  touch(writeJsonl(join(claudeProjectDir(store.root), `${sid}.jsonl`), records), at(40));

type Row = [string, string, string, RefKind, string, UseHow, boolean?];
/** [ts, alias, session, kind, name, how, loose] of claude events with project proj-alpha. */
const claudeRows = (rows: Row[]): Picked[] =>
  pick(rows.map(([ts, alias, sessionId, kind, name, how, loose]) => ({
    host: "", agent: "claude", alias, sessionId, ts, project: "proj-alpha", kind, name, how, loose: loose ?? false,
  })));

describe("A2.3 history rows of sessions that have a transcript", () => {
  const history = () =>
    writeJsonl(join(home, ".claude", "history.jsonl"), [
      historyEntry(CLAUDE_SID, at(0, 30), "/spb-plan go"),
      historyEntry(CLAUDE_SID, at(1, 30), "/escalate-context"),
      historyEntry(CLAUDE_SID, at(3), "/debugging"),
      historyEntry(CLAUDE_SID, at(6), ":cmd-pallet-history-only:"),
      historyEntry(CLAUDE_SID, at(7), ":cmd-pallet-history-only:"),
      historyEntry("s-other", at(8), "/spb-plan"),
    ]);
  const session = () => [
    claudeUser(CLAUDE_SID, at(0), slashCommand("spb-plan")),
    claudeHook(CLAUDE_SID, at(1), markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:")),
    claudeTool(CLAUDE_SID, at(2), "Skill", { skill: "debugging" }),
  ];
  const want = claudeRows([
    [at(0), "clipwx", CLAUDE_SID, "any", "spb-plan", "typed"],
    [at(1), "clipwx", CLAUDE_SID, "cmd", "escalate-context", "typed"],
    [at(2), "clipwx", CLAUDE_SID, "any", "debugging", "called"],
    // kept: the transcript only calls `debugging`, it has no typed use of it
    [at(3), "main", CLAUDE_SID, "any", "debugging", "typed"],
    // kept: rows of the same file do not drop each other
    [at(6), "main", CLAUDE_SID, "cmd", "history-only", "typed", true],
    [at(7), "main", CLAUDE_SID, "cmd", "history-only", "typed", true],
    // kept: another session
    [at(8), "main", "s-other", "any", "spb-plan", "typed"],
  ]);

  for (const order of [["main", "clipwx"], ["clipwx", "main"]] as const) {
    test(`row kept / dropped; ${order[0] === "main" ? "history read before the transcript store" : "transcript store read first"}`, async () => {
      const stores = { main: claudeStore("main"), clipwx: claudeStore("clipwx") };
      history();
      transcript(stores.clipwx, CLAUDE_SID, session());
      const ledger = await open();
      for (let run = 0; run < 2; run++) {
        for (const alias of order) await read(stores[alias], ledger);
        expect(events(ledger)).toEqual(want);
      }
      ledger.close();
    });
  }

  test("a history row that was stored before the transcript existed is dropped once the transcript has the use", async () => {
    const stores = { main: claudeStore("main"), clipwx: claudeStore("clipwx") };
    writeJsonl(join(home, ".claude", "history.jsonl"), [historyEntry(CLAUDE_SID, at(0, 30), "/spb-plan go")]);
    const ledger = await open();
    await read(stores.main, ledger);
    expect(who(ledger)).toEqual([[CLAUDE_SID, "spb-plan", "typed"]]);
    transcript(stores.clipwx, CLAUDE_SID, [claudeUser(CLAUDE_SID, at(0), slashCommand("spb-plan"))]);
    await read(stores.clipwx, ledger);
    expect(events(ledger)).toEqual(claudeRows([[at(0), "clipwx", CLAUDE_SID, "any", "spb-plan", "typed"]]));
    ledger.close();
  });
});

describe("A2.5 codex sub-agent rollout starts with a copy of the parent", () => {
  const SUB = "01a2a000-0000-7000-8000-0000000005ab";
  const PARENT = "01a2a000-0000-7000-8000-0000000005aa";
  const call = (ordinal: number, name: string) => ({
    ...codexLine(at(ordinal), "response_item", {
      type: "function_call",
      call_id: `call-${ordinal}`,
      name: "exec_command",
      arguments: JSON.stringify({ cmd: `cat ${skillPath(name)}` }),
    }),
    ordinal,
  });
  const meta = (ordinal: number, id: string, cwd: string, extra: Record<string, unknown> = {}) => ({
    ...codexLine(at(0), "session_meta", { id, session_id: id, cwd, timestamp: at(0), ...extra }),
    ordinal,
  });
  const rollout = async (records: unknown[]) => {
    const store: StoreRef = { agent: "codex", alias: "main", root: join(home, ".codex", "sessions") };
    const file = writeJsonl(join(store.root, "2026", "12", "20", `rollout-2026-12-20T10-00-00-${SUB}.jsonl`), records);
    touch(file, at(40));
    const ledger = await open();
    await read(store, ledger);
    const got = events(ledger).map((e) => [e.sessionId, e.project, e.name]);
    ledger.close();
    return got;
  };

  test("records with an ordinal below N do not count; the record at N does", async () => {
    const got = await rollout([
      meta(0, SUB, "/nonexistent-oas/proj-codex", { thread_source: "subagent", subagent_history_start_ordinal: 5 }),
      meta(1, PARENT, "/nonexistent-oas/proj-parent"),
      call(2, "noise-parent-early"),
      call(4, "noise-parent-last"),
      call(5, "own-first"),
      call(6, "own-next"),
    ]);
    expect(got).toEqual([[SUB, "proj-codex", "own-first"], [SUB, "proj-codex", "own-next"]]);
  });

  test("without the field every record counts", async () => {
    const got = await rollout([meta(0, SUB, "/nonexistent-oas/proj-codex"), call(1, "one"), call(2, "two")]);
    expect(got).toEqual([[SUB, "proj-codex", "one"], [SUB, "proj-codex", "two"]]);
  });
});

/** Invented record uuids, so that a fork can repeat them. */
const uuid = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORIG = "s-zzz-original";
const FORK = "s-aaa-fork";
/** What the original session holds: typed, hook marker and a call, each with its own record uuid. */
const originalRecords = () => [
  claudeUser(ORIG, at(0), slashCommand("spb-plan"), { uuid: uuid(1) }),
  { ...claudeHook(ORIG, at(1), markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:")), uuid: uuid(2) },
  claudeTool(ORIG, at(2), "Skill", { skill: "abw" }, { uuid: uuid(3) }),
];
/** A fork repeats the records under its own session id, then goes on. */
const forkRecords = () => [
  ...originalRecords().map((r) => ({ ...r, sessionId: FORK })),
  claudeTool(FORK, at(5), "Skill", { skill: "debugging" }, { uuid: uuid(4) }),
];
const FORKED = [[ORIG, "spb-plan", "typed"], [ORIG, "escalate-context", "typed"], [ORIG, "abw", "called"], [FORK, "debugging", "called"]];

/** The original file first, then the fork a moment later: the file birth times tell them apart. */
function originalThenFork(original: StoreRef, fork: StoreRef): { first: string; second: string } {
  const first = transcript(original, ORIG, originalRecords());
  Bun.sleepSync(30);
  const second = transcript(fork, FORK, forkRecords());
  expect(statSync(first).birthtimeMs).toBeLessThan(statSync(second).birthtimeMs);
  return { first, second };
}

describe("A2.6 forked claude session: records copied with the same uuid", () => {
  test("one record is one use; the session whose file was born first keeps it", async () => {
    const store = claudeStore("main");
    originalThenFork(store, store);
    const ledger = await open();
    await read(store, ledger);
    expect(who(ledger)).toEqual(FORKED);
    await read(store, ledger);
    expect(who(ledger)).toEqual(FORKED);
    expect(Object.keys(ledger.events(...ALL_TIME)[0])).not.toContain("uuid");
    expect(JSON.stringify(ledger.events(...ALL_TIME))).not.toContain("f0000000-");
    ledger.close();
  });

  test("read order does not matter: the fork's store is read first", async () => {
    const original = claudeStore("main");
    const fork = claudeStore("clipwx");
    originalThenFork(original, fork);
    const ledger = await open();
    await read(fork, ledger);
    await read(original, ledger);
    expect(who(ledger)).toEqual(FORKED);
    ledger.close();
  });

  test("born = birth time at the first commit: a rewritten or deleted original still keeps its records", async () => {
    const store = claudeStore("main");
    const { first } = originalThenFork(store, store);
    const ledger = await open();
    await read(store, ledger);
    // replaced by a new file (born after the fork) that holds one record more
    const next = writeJsonl(join(root, "rewrite.jsonl"), [
      ...originalRecords(),
      claudeTool(ORIG, at(6), "Skill", { skill: "later" }, { uuid: uuid(5) }),
    ]);
    touch(next, at(41));
    renameSync(next, first);
    await read(store, ledger);
    const want = [...FORKED, [ORIG, "later", "called"]];
    expect(who(ledger)).toEqual(want);
    unlinkSync(first);
    await read(store, ledger);
    expect(who(ledger)).toEqual(want);
    ledger.close();
  });

  test("same birth time (both sessions in one file) -> the smallest session id keeps the record", async () => {
    const store = claudeStore("main");
    transcript(store, "s-both", ["s-bbb", "s-aaa"].map((sid) => claudeTool(sid, at(0), "Skill", { skill: "abw" }, { uuid: uuid(9) })));
    const ledger = await open();
    await read(store, ledger);
    expect(who(ledger)).toEqual([["s-aaa", "abw", "called"]]);
    ledger.close();
  });

  test("the payload of this machine has each copied record once and no uuid", async () => {
    const store = claudeStore("main");
    originalThenFork(store, store);
    const { collectLocalUses } = await load("uses/collect");
    const payload = collectLocalUses(home, "bhd-main4", WINDOW);
    expect(payload.events.length).toBe(FORKED.length);
    expect(payload.sources[0].events).toBe(FORKED.length);
    expect(JSON.stringify(payload)).not.toContain("f0000000-");
    expect(payload.events.some((e: UseEvent) => "uuid" in e)).toBe(false);
  });
});

describe("A2.6 what is never merged", () => {
  const both = async (records: [string, unknown[]][]) => {
    const store = claudeStore("main");
    for (const [sid, recs] of records) transcript(store, sid, recs);
    const ledger = await open();
    await read(store, ledger);
    const got = who(ledger).sort();
    ledger.close();
    return got;
  };
  const skill = (sid: string, name: string, id: number) => claudeTool(sid, at(0), "Skill", { skill: name }, { uuid: uuid(id) });

  test("same millisecond, different uuid -> both stay", async () => {
    expect(await both([["s-1", [skill("s-1", "abw", 11)]], ["s-2", [skill("s-2", "abw", 12)]]])).toEqual([
      ["s-1", "abw", "called"],
      ["s-2", "abw", "called"],
    ]);
  });

  test("same uuid, another name -> both stay", async () => {
    expect(await both([["s-1", [skill("s-1", "abw", 13)]], ["s-2", [skill("s-2", "debugging", 13)]]])).toEqual([
      ["s-1", "abw", "called"],
      ["s-2", "debugging", "called"],
    ]);
  });

  test("two history-only sessions (null uuid) -> both stay", async () => {
    const store = claudeStore("main");
    writeJsonl(join(home, ".claude", "history.jsonl"), [historyEntry("s-1", at(0), "/abw"), historyEntry("s-2", at(0), "/abw")]);
    const ledger = await open();
    await read(store, ledger);
    expect(who(ledger).sort()).toEqual([["s-1", "abw", "typed"], ["s-2", "abw", "typed"]]);
    ledger.close();
  });

  test("agy: the same second in two sessions -> both stay", async () => {
    const store: StoreRef = { agent: "antigravity", alias: "antigravity-cli", root: join(home, ".gemini", "antigravity-cli") };
    for (const sid of ["a-1", "a-2"]) {
      const file = writeJsonl(join(store.root, "brain", sid, ".system_generated", "logs", "transcript_full.jsonl"), [
        {
          step_index: 0, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-20T10:00:00Z",
          tool_calls: [{ name: "read_file", args: { Path: skillPath("abw") } }],
        },
      ]);
      touch(file, at(40));
    }
    const ledger = await open();
    await read(store, ledger);
    expect(who(ledger).sort()).toEqual([["a-1", "abw", "read"], ["a-2", "abw", "read"]]);
    ledger.close();
  });
});

/** The ledger schema that 4ea87ea wrote on real machines (no events.uuid, no files.born). */
function oldLedger(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE events (
      agent TEXT NOT NULL, alias TEXT NOT NULL, session_id TEXT NOT NULL, ts TEXT NOT NULL,
      kind TEXT NOT NULL, name TEXT NOT NULL, how TEXT NOT NULL, loose INTEGER NOT NULL,
      host TEXT NOT NULL, project TEXT, file TEXT,
      PRIMARY KEY (agent, alias, session_id, ts, kind, name, how));
    CREATE INDEX events_ts ON events (ts);
    CREATE INDEX events_file ON events (file);
    CREATE TABLE files (
      path TEXT PRIMARY KEY, rules TEXT NOT NULL, size INTEGER NOT NULL, pos INTEGER NOT NULL,
      head TEXT NOT NULL, tail TEXT NOT NULL, session_id TEXT, cwd TEXT, ts TEXT, mtime REAL);
    CREATE TABLE oldest (agent TEXT NOT NULL, alias TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (agent, alias));`);
  for (const sid of ["old-1", "old-2"]) {
    db.run("INSERT INTO events VALUES ('claude', 'main', ?, ?, 'any', 'kept-row', 'called', 0, '', NULL, '/gone.jsonl')", [sid, at(0)]);
  }
  db.run("INSERT INTO files VALUES ('/gone.jsonl', 'uses-1', 1, 1, 'h', 't', NULL, NULL, NULL, NULL)");
  db.close();
}

const columns = (path: string, table: string): string[] => {
  const db = new Database(path, { readonly: true });
  const names = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  db.close();
  return names;
};

describe("A2.6b a ledger with the old schema", () => {
  const STATE = { size: 1, offset: 1, head: "h", tail: "t", sessionId: null, cwd: null };

  test("opens, gets the new columns, keeps its rows and accepts new commits", async () => {
    oldLedger(ledgerPath());
    let ledger = await open();
    expect(who(ledger)).toEqual([["old-1", "kept-row", "called"], ["old-2", "kept-row", "called"]]);
    ledger.commitFile(join(root, "new.jsonl"), STATE, [use({ sessionId: "new-1", ts: at(1) })]);
    ledger.close();
    ledger = await open();
    expect(who(ledger).map((r) => r[0])).toEqual(["old-1", "old-2", "new-1"]);
    ledger.close();
    expect(columns(ledgerPath(), "events")).toContain("uuid");
    expect(columns(ledgerPath(), "files")).toContain("born");
  });

  test("a fork read into an old ledger is merged", async () => {
    oldLedger(ledgerPath());
    const store = claudeStore("main");
    originalThenFork(store, store);
    const ledger = await open();
    expect((await read(store, ledger)).failed).toBeNull();
    expect(who(ledger).filter((r) => r[0] !== "old-1" && r[0] !== "old-2")).toEqual(FORKED);
    ledger.close();
  });
});

describe("A2.8 a file with the same size and mtime is not opened again", () => {
  const claude = () => ({ store: claudeStore("main"), record: (name: string) => [claudeTool("s-same", at(0), "Skill", { skill: name }, { uuid: uuid(21) })] });
  const codex = () => ({
    store: { agent: "codex", alias: "main", root: join(home, ".codex", "sessions") } as StoreRef,
    record: (name: string) => [
      codexLine(at(0), "response_item", { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: `cat ${skillPath(name)}` }) }),
    ],
  });

  for (const [harness, make] of [["claude", claude], ["codex", codex]] as const) {
    test(`${harness}: unreadable and changed content with the old size and mtime is left alone`, async () => {
      const { store, record } = make();
      const file = join(store.root, "p", "s-same.jsonl");
      const records = record("first-name");
      touch(writeJsonl(file, records), at(40));
      const ledger = await open();
      await read(store, ledger);
      expect(events(ledger).map((e) => e.name)).toEqual(["first-name"]);

      // same length, other name, same mtime, and no permission to open it
      const changed = JSON.stringify(records).replaceAll("first-name", "other-name");
      writeText(file, (JSON.parse(changed) as unknown[]).map((r) => JSON.stringify(r)).join("\n") + "\n");
      touch(file, at(40));
      chmodSync(file, 0o000);
      expect((await read(store, ledger)).failed).toBeNull();
      expect(events(ledger).map((e) => e.name)).toEqual(["first-name"]);

      chmodSync(file, 0o600);
      touch(file, at(41));
      await read(store, ledger);
      expect(events(ledger).map((e) => e.name).sort()).toEqual(["first-name", "other-name"]);
      ledger.close();
    });
  }
});
