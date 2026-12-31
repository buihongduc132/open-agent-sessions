/**
 * RED T1: the cost pass over local stores (src/uses/perf-read.ts `collectPerf`) and its way into the payload and the
 * fleet pull (src/uses/collect.ts). Real files in a temp home; no ssh: `runRemote` is injected.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, lstatSync, readlinkSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, HostEntry } from "../../src/config/types";
import type { LoadStep, PerfPayload, ThreadSum } from "../../src/uses/perf-types";
import type { UsesPayload } from "../../src/uses/types";
import { LEAK, NOW, WINDOW, at, below, cmdPath, jsonlText, load, mountTable, sandbox, touch, use, writeJsonl, writeText } from "./fixtures";
import { claudeUser, hermesDb, grokCall, grokDir, seedPi, seedZcode, writeGrokSummary, PI_SID, ZCODE_SID, type HermesMsg } from "./stores";
import { listing, reply, skillBody, t, textBlock, toolResult, toolUse, usage } from "./perf-fixtures";

let home: string;
let done: () => void;
beforeEach(() => ({ home, done } = sandbox()));
afterEach(() => done());

const HOST = "bhd-main4";
const ledgerFile = () => join(home, ".local", "share", "oas", "uses.sqlite");
const local = async (opts: Record<string, unknown> = {}): Promise<UsesPayload> =>
  (await load("uses/collect")).collectLocalUses(home, HOST, WINDOW, opts);
/** The cost pass alone over the stores of the temp home. */
async function pass(): Promise<PerfPayload> {
  const { discoverStores } = await load("uses/readers");
  const { collectPerf } = await load("uses/perf-read");
  return collectPerf(discoverStores(home), WINDOW, ledgerFile());
}
const names = (p: PerfPayload) => p.steps.map((s) => s.name).sort();
const total = (rows: ThreadSum[], key: "threads" | "listed" | "requests") => rows.reduce((n, r) => n + r[key], 0);

const transcript = (file: string) => join(home, ".claude", "projects", "-p", `${file}.jsonl`);
const put = (path: string, records: unknown[]) => touch(writeJsonl(path, records), at(40));

/** One request that reads the cmd `name`: ids `msg_<tag>` and `msg_<tag>_done`. */
const readCmd = (sid: string, s: number, tag: string, name: string) => [
  claudeUser(sid, t(s), "go"),
  reply(sid, s + 1, `msg_${tag}`, toolUse(`toolu_${tag}`, "Read", { file_path: cmdPath(name) })),
  toolResult(sid, s + 2, `toolu_${tag}`, "abcd"),
  reply(sid, s + 3, `msg_${tag}_done`, textBlock("ok")),
];

describe("payload.perf", () => {
  test("collectLocalUses: steps, thread sums, active days; metadata only", async () => {
    put(transcript("s1"), [
      listing("s1", 0, "- debugging: Find the root cause"),
      claudeUser("s1", t(1), LEAK),
      reply("s1", 2, "msg_1", toolUse("toolu_1", "Skill", { skill: "debugging" }), usage(10, 0, 990)),
      toolResult("s1", 3, "toolu_1", "Launching skill: debugging"),
      skillBody("s1", 3, "toolu_1", `${LEAK}${"b".repeat(100)}`),
      reply("s1", 4, "msg_2", textBlock(LEAK)),
    ]);
    const p = await local();
    const perf = p.perf!;
    expect(perf.steps.map((s) => [s.agent, s.alias, s.sessionId, s.name, s.route, s.request, s.waitMs, s.ctx])).toEqual([
      ["claude", "main", "s1", "debugging", "tool", "msg_1", 2000, 1000], // t(3) - t(1); 10 + 990
    ]);
    expect(perf.threads.map((r) => [r.agent, r.alias, r.day, r.threads, r.listed, r.requests])).toEqual([
      ["claude", "main", "2026-12-20", 1, 1, 2],
    ]);
    expect(perf.active).toEqual([["claude", "main", "s1", "2026-12-20"]]);
    expect(perf.unread).toEqual([]);
    expect(JSON.stringify(perf)).not.toContain("SECRET");
  });

  test("a broken pass: perf null, one stderr line with the cause, the use report stays", async () => {
    put(transcript("s1"), readCmd("s1", 0, "a", "x"));
    const read = await load("uses/perf-read");
    const broken = spyOn(read, "collectPerf").mockImplementation(() => {
      throw new Error("boom-cause");
    });
    const written: string[] = [];
    const err = spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }) as never);
    try {
      const p = await local();
      expect(p.perf).toBeNull();
      expect(p.events.map((e) => e.name)).toEqual(["x"]);
      expect(broken).toHaveBeenCalledTimes(1);
      const lines = written.join("").split("\n").filter(Boolean);
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain("boom-cause");
    } finally {
      err.mockRestore();
      broken.mockRestore();
    }
  });

  test("a store on a network disk is never opened; its source is unread", async () => {
    put(transcript("s1"), readCmd("s1", 0, "a", "x"));
    const root = join(home, ".claude", "projects");
    const calls: string[] = [];
    const io = {
      mounts: () => mountTable([[root, "nfs4"]]),
      lstat: (path: string) => (calls.push(path), lstatSync(path)),
      readlink: (path: string) => (calls.push(path), readlinkSync(path)),
    };
    const p = await local({ io });
    expect(p.perf!.unread).toEqual(["claude:main"]);
    expect([p.perf!.steps, p.perf!.threads, p.perf!.active]).toEqual([[], [], []]);
    expect(below(calls, root)).toEqual([]);
  });

  test("collectPerf: `network: true` is enough, the files are not read", async () => {
    put(transcript("s1"), readCmd("s1", 0, "a", "x"));
    const { collectPerf } = await load("uses/perf-read");
    const store = { agent: "claude", alias: "main", root: join(home, ".claude", "projects"), network: true };
    const perf = collectPerf([store], WINDOW, ledgerFile());
    expect([perf.steps, perf.active, perf.unread]).toEqual([[], [], ["claude:main"]]);
  });
});

describe("R9 files", () => {
  test("R9: same size and mtime -> not opened; changed -> replaced; deleted -> rows stay", async () => {
    const path = put(transcript("s1"), readCmd("s1", 0, "a", "x1"));
    expect(names(await pass())).toEqual(["x1"]);
    const before = statSync(path).size;
    put(path, readCmd("s1", 0, "a", "x2")); // same size, same mtime
    expect(statSync(path).size).toBe(before);
    expect(names(await pass())).toEqual(["x1"]);
    utimesSync(path, new Date(at(41)), new Date(at(41)));
    expect(names(await pass())).toEqual(["x2"]);
    unlinkSync(path);
    const gone = await pass();
    expect(names(gone)).toEqual(["x2"]);
    expect(total(gone.threads, "threads")).toBe(1);
  });

  test("a broken line is passed over; half a last line is read when it is whole", async () => {
    const first = jsonlText(readCmd("s1", 0, "a", "x"));
    const later = jsonlText(readCmd("s1", 10, "b", "y"));
    const cut = later.indexOf("msg_b") + 3; // inside the call line of `y`
    const path = writeText(transcript("s1"), `${first}{"type":"assistant", not json\n${later.slice(0, cut)}`);
    touch(path, at(40));
    expect(names(await pass())).toEqual(["x"]);
    appendFileSync(path, later.slice(cut));
    touch(path, at(41));
    const whole = await pass();
    expect(names(whole)).toEqual(["x", "y"]);
    expect(total(whole.threads, "requests")).toBe(4);
  });
});

describe("R10 harnesses without a reader", () => {
  test("R10: active days only: JSONL by the record times, DB stores by a query, a file without time by its mtime", async () => {
    const pi = seedPi(home);
    put(join(pi.root, "--p2--", "2026-12-21T00-00-00-000Z_p2.jsonl"), [
      { type: "session", version: 3, id: "pi-two", timestamp: "2026-12-21T01:00:00.000Z", cwd: "/nonexistent-oas/p2" },
      { type: "message", id: "m1", timestamp: "2026-12-22T01:00:00.000Z", message: { role: "user", content: "x" } },
    ]);
    seedZcode(home);
    const dir = grokDir(home);
    writeGrokSummary(dir);
    touch(writeJsonl(join(dir, "chat_history.jsonl"), [grokCall("read_file", { target_file: cmdPath("x") })]), "2026-12-18T12:00:00.000Z");
    const perf = await pass();
    expect([perf.steps, perf.threads]).toEqual([[], []]);
    expect(perf.active.map((a) => a.join("|")).sort()).toEqual(
      [
        `grok|main|${dir.split("/").pop()}|2026-12-18`,
        `pi|main|${PI_SID}|2026-12-20`,
        "pi|main|pi-two|2026-12-21",
        "pi|main|pi-two|2026-12-22",
        `zcode|main|${ZCODE_SID}|2026-12-20`,
      ].sort(),
    );
  });
});

describe("R11 copied transcripts", () => {
  /** The original: a list, one load of `x`. The fork: a copy of it under its own session id, then a load of `y`. */
  const original = () => [listing("orig", 0, "- debugging: d"), ...readCmd("orig", 1, "a", "x")];
  const fork = () => [listing("fork", 0, "- debugging: d"), ...readCmd("fork", 1, "a", "x"), ...readCmd("fork", 10, "c", "y")];
  const owners = (p: PerfPayload) => p.steps.map((s: LoadStep) => `${s.name}:${s.sessionId}`).sort();

  test("R11: original born first: the fork adds only its own requests and no list", async () => {
    put(transcript("2-original"), original());
    Bun.sleepSync(30);
    put(transcript("1-fork"), fork()); // sorts first, born second
    const perf = await pass();
    expect(owners(perf)).toEqual(["x:orig", "y:fork"]);
    expect([total(perf.threads, "threads"), total(perf.threads, "requests"), total(perf.threads, "listed")]).toEqual([2, 4, 1]);
  });

  test("R11: fork born first: it owns all, the other file adds nothing, not even a thread", async () => {
    put(transcript("2-fork"), fork());
    Bun.sleepSync(30);
    put(transcript("1-original"), original());
    const perf = await pass();
    expect(owners(perf)).toEqual(["x:fork", "y:fork"]);
    expect([total(perf.threads, "threads"), total(perf.threads, "requests"), total(perf.threads, "listed")]).toEqual([1, 4, 1]);
  });

  test("R11: the owner rows stay when the owner file is deleted", async () => {
    const owner = put(transcript("s1"), readCmd("s1", 0, "a", "x"));
    await pass();
    unlinkSync(owner);
    put(transcript("s2"), readCmd("s2", 0, "a", "x")); // the same message ids
    const perf = await pass();
    expect(owners(perf)).toEqual(["x:s1"]);
    expect(total(perf.threads, "threads")).toBe(1);
  });
});

describe("hermes", () => {
  const msgs = (session: string): HermesMsg[] => [
    { session, role: "user", ts: at(0), content: "go" },
    { session, role: "assistant", ts: at(1), calls: [["skill_view", { name: "debugging" }]] },
  ];
  const db = (path: string, session: string) => hermesDb(path, [{ id: session }], msgs(session));

  test("the same message ids in two databases keep both; a second run adds nothing", async () => {
    db(join(home, ".hermes", "state.db"), "sess-a");
    db(join(home, ".hermes", "profiles", "coder", "state.db"), "sess-b");
    for (let run = 0; run < 2; run++) {
      const perf = await pass();
      expect(perf.steps.map((s) => [s.alias, s.sessionId, s.request]).sort()).toEqual([
        ["hermes-coder", "sess-b", "sess-b:2"],
        ["main", "sess-a", "sess-a:2"],
      ]);
      expect([total(perf.threads, "threads"), total(perf.threads, "requests")]).toEqual([2, 2]);
    }
  });

  test("R14: the list comes from system_prompts by sessions.system_prompt_hash", async () => {
    const path = db(join(home, ".hermes", "state.db"), "sess-a");
    const sql = new Database(path);
    sql.exec("CREATE TABLE system_prompts (hash TEXT PRIMARY KEY, prompt TEXT NOT NULL)");
    sql.exec("ALTER TABLE sessions ADD COLUMN system_prompt_hash TEXT");
    sql.run("INSERT INTO system_prompts VALUES ('h1', ?)", ["<available_skills>\n  web:\n    - abw: Browser\n</available_skills>"]);
    sql.run("UPDATE sessions SET system_prompt = NULL, system_prompt_hash = 'h1'");
    sql.close();
    const perf = await pass();
    expect(total(perf.threads, "listed")).toBe(1);
    expect(perf.threads[0].skill.chars).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ fleet

const DAYS = ["2026-11-15", "2026-12-20"];
const noon = (day: string) => `${day}T12:00:00.000Z`;
const WEEK = { since: "2026-12-17T12:00:00.000Z", until: NOW.toISOString() };
const sum = { lines: 1, chars: 40, carried: 0 };

/** A peer's answer over 45 days: one of everything on each of DAYS. */
const answer = (perf: boolean): UsesPayload => ({
  host: "calls-itself-else",
  window: WINDOW,
  events: DAYS.map((d) => use({ agent: "claude", sessionId: `r-${d}`, ts: noon(d) })),
  sources: [{ host: "calls-itself-else", source: "claude:main", oldest: noon("2026-11-01"), typedOldest: null, events: 2, failed: null }],
  links: [],
  ...(perf
    ? {
        perf: {
          steps: DAYS.map((d) => ({
            agent: "claude", alias: "main", sessionId: `r-${d}`, thread: `r-${d}`, request: `m-${d}`, ts: noon(d), target: "item" as const,
            kind: "cmd" as const, name: "x", route: "tool" as const, waitMs: 1, share: 1, calls: 1, chars: 4, ctx: 1, after: 0,
          })),
          threads: DAYS.map((day) => ({ agent: "claude", alias: "main", day, threads: 1, listed: 1, requests: 1, cmd: sum, ref: sum, skill: sum })),
          active: DAYS.map((d) => ["claude", "main", `r-${d}`, d] as [string, string, string, string]),
          unread: [],
        },
      }
    : {}),
});

const config = {
  agents: [], host_name: HOST, hosts: [{ name: "bhd-main2", ssh: "bhd-main2", oas: "/x/oas", enabled: true, timeout_s: 5 } as HostEntry],
} as unknown as Config;
type Run = (h: HostEntry, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
const answers = (perf: boolean): Run => async () => ({ exitCode: 0, stdout: JSON.stringify(answer(perf)), stderr: "" });
const down: Run = async () => ({ exitCode: 255, stdout: "", stderr: "down" });
const fleet = async (run: Run) => (await load("uses/collect")).collectFleetUses(config, home, WEEK, { runRemote: run, now: NOW });

describe("fleet", () => {
  test("R12: --since 7d cuts a 45-day answer, live and saved", async () => {
    for (const run of [answers(true), down]) {
      const out = await fleet(run);
      const perf: PerfPayload = out.payloads[1].perf;
      expect(perf.steps.map((s) => s.ts)).toEqual([noon("2026-12-20")]);
      expect(perf.threads.map((r) => r.day)).toEqual(["2026-12-20"]);
      expect(perf.active).toEqual([["claude", "main", "r-2026-12-20", "2026-12-20"]]);
      // the machine of this run has its own pass, over no store
      expect([out.payloads[0].perf.steps, out.payloads[0].perf.active]).toEqual([[], []]);
    }
  });

  test("R8b: a peer without perf keeps its uses, is named missing and has no share", async () => {
    const out = await fleet(answers(false));
    expect(out.payloads[1].events.length).toBe(1);
    expect(out.payloads[1].perf ?? null).toBeNull();
    const { buildSkillsReport } = await load("uses/report");
    const catalog = [{ kind: "cmd", name: "spb-plan", description: "d", family: null, legacy: false, addedAt: null, formerNames: [], path: "/nonexistent-oas/x.md" }];
    const report = buildSkillsReport({ ...out, catalog, window: WEEK, generatedAt: NOW.toISOString() });
    expect(report.perf!.missing).toEqual(["bhd-main2"]);
    expect(report.rows.map((r: { host: string; counted: boolean }) => [r.host, r.counted])).toEqual([["bhd-main2", false]]);
    expect(report.active.filter((a: { host: string }) => a.host === "bhd-main2")).toEqual([]);
  });
});
