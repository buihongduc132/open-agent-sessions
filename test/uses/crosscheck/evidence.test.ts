/**
 * RED: plan Amendment A3 rules A3.1, A3.1b, A3.1c, A3.4: how far back a source can prove its uses.
 * Read through the public payload: collectLocalUses(...).sources[].
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { USES_RULES_VERSION, type UseSource, type UsesPayload } from "../../../src/uses/types";
import { WINDOW, appendJsonl, at, load, retag, sandbox, skillPath, touch, writeJsonl, writeText } from "../fixtures";
import {
  claudeAssistant, claudeProjectDir, claudeTool, codexLine, grokDir, hermesDb, historyEntry, seedGrok, writeGrokSummary,
} from "../stores";

let home: string;
let done: () => void;
beforeEach(() => ({ home, done } = sandbox()));
afterEach(() => done());

/** A time on a day of 2026, `day("12-01")`. */
const day = (monthDay: string, time = "10:00"): string => `2026-${monthDay}T${time}:00.000Z`;

async function local(): Promise<UsesPayload> {
  return (await load("uses/collect")).collectLocalUses(home, "bhd-main4", WINDOW);
}
const sourceOf = (p: UsesPayload, name: string): UseSource => p.sources.find((s) => s.source === name)!;
const source = async (name: string) => sourceOf(await local(), name);
/** The claude rule gives a day: only the first 10 characters are compared. */
const oldestDay = (s: UseSource): string | null => s.oldest?.slice(0, 10) ?? null;

// ------------------------------------------------------------------ claude
const projects = (alias: string) => join(home, alias === "main" ? ".claude" : `.claude-${alias}`, "projects");
const transcriptPath = (sid: string, alias: string) => join(claudeProjectDir(projects(alias)), `${sid}.jsonl`);
const talk = (sid: string, ts: string) => claudeAssistant(sid, ts, { type: "text", text: "hello" });

/** Plain talk (no search string): first record at `first`, last write at `mtime`. */
const plain = (sid: string, first: string, mtime = first, alias = "main"): string =>
  touch(writeJsonl(transcriptPath(sid, alias), [talk(sid, first)]), mtime);
/** One `Skill` call: the skill name is the session id. */
const used = (sid: string, first: string, mtime = first): string =>
  touch(writeJsonl(transcriptPath(sid, "main"), [claudeTool(sid, first, "Skill", { skill: sid })]), mtime);
const history = (...entries: [string, string][]) =>
  writeJsonl(join(home, ".claude", "history.jsonl"), entries.map(([sid, ts]) => historyEntry(sid, ts, "/spb-plan go")));

describe("A3.1 claude: oldest = first day of the last run of transcript days (no 2 neighbours > 7 days apart)", () => {
  test("old files with mtimes inside the window, a hole, a recent run -> the start of the recent run", async () => {
    for (const d of ["11-10", "11-12", "12-10", "12-15", "12-20"]) plain(`s-${d}`, day(d));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-10");
  });

  test("8 days apart cut the run (calendar days, not hours)", async () => {
    plain("s-a", day("12-01", "23:00"));
    plain("s-b", day("12-09", "01:00"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-09");
  });

  test("7 days apart join the run", async () => {
    plain("s-a", day("12-01", "01:00"));
    plain("s-b", day("12-08", "23:00"));
    plain("s-c", day("12-15", "00:30"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-01");
  });

  test("the day of the first record and the day of the mtime both count", async () => {
    plain("s-old", day("11-10"));
    plain("s-long", day("12-02"), day("12-08"));
    plain("s-new", day("12-14"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-02");
  });

  test("a transcript without any search string is a day like any other", async () => {
    used("s-1", day("11-10"));
    used("s-2", day("12-06"));
    plain("s-3", day("12-12"));
    used("s-4", day("12-18"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-06");
  });

  test("a file older than since gives no use, but its days count", async () => {
    used("s-ancient", day("09-01"));
    used("s-skipped", day("10-30"), day("11-05"));
    used("s-new", day("11-10"));
    const p = await local();
    expect(p.events.map((e) => e.name)).toEqual(["s-new"]);
    expect(oldestDay(sourceOf(p, "claude:main"))).toBe("2026-10-30");
  });

  test("a transcript that grows keeps every mtime day it was seen with", async () => {
    const file = plain("s-long", day("11-28"), day("12-04"));
    await local();
    appendJsonl(file, [talk("s-long", day("12-10"))]);
    touch(file, day("12-10"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-11-28");
  });

  test("days stay after the transcript is deleted", async () => {
    plain("s-old", day("11-10"));
    const gone = [plain("s-a", day("12-02")), plain("s-b", day("12-08"))];
    plain("s-c", day("12-14"));
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-02");
    for (const file of gone) unlinkSync(file);
    expect(oldestDay(await source("claude:main"))).toBe("2026-12-02");
  });

  test("each claude store has its own days", async () => {
    plain("s-a", day("11-10"));
    plain("s-b", day("12-20"));
    plain("s-c", day("12-14"), day("12-14"), "clipwx");
    const p = await local();
    expect(oldestDay(sourceOf(p, "claude:main"))).toBe("2026-12-20");
    expect(oldestDay(sourceOf(p, "claude:clipwx"))).toBe("2026-12-14");
  });
});

describe("A3.1 + A3.1b history.jsonl feeds typedOldest, never oldest", () => {
  test("history entries before the window and inside a hole do not move oldest", async () => {
    plain("s-a", day("12-01"));
    plain("s-b", day("12-14"));
    history(["s-gone", "2026-07-24T00:00:00.000Z"], ["s-gone-2", day("12-07")]);
    const p = await local();
    expect(p.events.map((e) => [e.sessionId, e.name, e.how])).toEqual([["s-gone-2", "spb-plan", "typed"]]);
    const s = sourceOf(p, "claude:main");
    expect(oldestDay(s)).toBe("2026-12-14");
    expect(s.typedOldest).toBe("2026-07-24T00:00:00.000Z");
  });

  test("history without any transcript -> the use is there, oldest null, typedOldest set", async () => {
    writeText(join(projects("main"), ".keep"), "");
    history(["s-gone", day("11-20")]);
    const p = await local();
    expect(p.events.map((e) => e.name)).toEqual(["spb-plan"]);
    expect(sourceOf(p, "claude:main").oldest).toBeNull();
    expect(sourceOf(p, "claude:main").typedOldest).toBe(day("11-20"));
  });

  test("no history.jsonl -> typedOldest null", async () => {
    plain("s-a", day("12-20"));
    expect((await source("claude:main")).typedOldest).toBeNull();
  });
});

// ------------------------------------------------------------------ other harnesses
const hermes = () =>
  hermesDb(join(home, ".hermes", "state.db"), [{ id: "s-h" }], [
    { session: "s-h", role: "user", ts: day("07-01"), content: "hello" },
    { session: "s-h", role: "user", ts: day("12-20"), content: "hello" },
  ]);
const codexFile = (sid: string, ts: string) =>
  touch(
    writeJsonl(join(home, ".codex", "sessions", `rollout-${sid}.jsonl`), [
      codexLine(ts, "session_meta", { id: sid, session_id: sid, timestamp: ts, cwd: "/nonexistent-oas/proj-beta" }),
    ]),
    ts,
  );

describe("A3.1 other harnesses: the oldest record, no hole rule, no typedOldest", () => {
  test("an idle DB store keeps its oldest record", async () => {
    hermes();
    const s = await source("hermes:main");
    expect(oldestDay(s)).toBe("2026-07-01");
    expect(s.typedOldest).toBeNull();
  });

  test("a file store with a hole keeps its oldest record", async () => {
    codexFile("s-old", day("07-01"));
    codexFile("s-new", day("12-20"));
    const s = await source("codex:main");
    expect(oldestDay(s)).toBe("2026-07-01");
    expect(s.typedOldest).toBeNull();
  });
});

// ------------------------------------------------------------------ rules version
const ledgerFile = () => join(home, ".local", "share", "oas", "uses.sqlite");

/** The ledger of commit 9baa996: no rules row, no days; `oldest` as given. */
function oldLedger(rows: [string, string, string][]): void {
  mkdirSync(dirname(ledgerFile()), { recursive: true });
  const db = new Database(ledgerFile());
  db.exec(`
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
  `);
  for (const row of rows) db.run("INSERT INTO oldest VALUES (?, ?, ?)", row);
  db.close();
}

describe("A3.1c another rules version empties the stored oldest dates; the same run notes them again", () => {
  test("a ledger without a rules row, claude `oldest` from history -> the transcript date", async () => {
    oldLedger([["claude", "main", "2026-07-24T00:00:00.000Z"], ["hermes", "main", "2026-01-01T00:00:00.000Z"]]);
    history(["s-gone", "2026-07-24T00:00:00.000Z"]);
    plain("s-a", day("12-20"));
    hermes();
    const p = await local();
    expect(oldestDay(sourceOf(p, "claude:main"))).toBe("2026-12-20");
    expect(sourceOf(p, "claude:main").typedOldest).toBe("2026-07-24T00:00:00.000Z");
    expect(oldestDay(sourceOf(p, "hermes:main"))).toBe("2026-07-01");
  });

  test("another version in the rules row: dates are noted again, claude days stay", async () => {
    plain("s-old", day("11-10"));
    const gone = plain("s-a", day("12-02"));
    plain("s-b", day("12-08"));
    plain("s-c", day("12-14"));
    hermes();
    await local();
    const ledger = (await load("uses/ledger")).openUseLedger(ledgerFile());
    ledger.noteOldest("hermes", "main", "2026-01-01T00:00:00.000Z"); // a date that the old rules left
    ledger.close();
    unlinkSync(gone);
    expect(retag(ledgerFile(), USES_RULES_VERSION, "uses-0")).toBeGreaterThan(0);
    const p = await local();
    expect(oldestDay(sourceOf(p, "claude:main"))).toBe("2026-12-02");
    expect(oldestDay(sourceOf(p, "hermes:main"))).toBe("2026-07-01");
  });

  test("the same rules version: the stored date of a deleted file stays", async () => {
    const old = codexFile("s-old", day("07-01"));
    codexFile("s-new", day("12-20"));
    await local();
    unlinkSync(old);
    expect(oldestDay(await source("codex:main"))).toBe("2026-07-01");
  });
});

// ------------------------------------------------------------------ grok
/** A grok session without any use; `created` null = no summary.json. */
function quietGrok(created: string | null, mtime: string): void {
  const dir = grokDir(home, "01a2a000-0000-7000-8000-0000000000aa");
  if (created) writeGrokSummary(dir, created);
  touch(writeJsonl(join(dir, "chat_history.jsonl"), [{ type: "system", content: skillPath("noise-system") }]), mtime);
}

describe("A3.4 grok oldest = oldest summary.json created_at, else file mtime", () => {
  test("a session without any use still dates the store", async () => {
    seedGrok(home);
    quietGrok("2026-07-05T00:00:00.000Z", at(40));
    expect((await source("grok:main")).oldest).toBe("2026-07-05T00:00:00.000Z");
  });

  test("a session older than since: created_at, not the mtime", async () => {
    seedGrok(home);
    quietGrok("2026-06-01T00:00:00.000Z", day("10-01"));
    expect((await source("grok:main")).oldest).toBe("2026-06-01T00:00:00.000Z");
  });

  test("no summary.json -> the file mtime", async () => {
    quietGrok(null, "2026-12-18T07:00:00.000Z");
    expect((await source("grok:main")).oldest).toBe("2026-12-18T07:00:00.000Z");
  });
});
