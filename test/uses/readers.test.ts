/**
 * RED [U4]: one reader per harness (plan B5) and store discovery. Modules: src/uses/{readers,ledger}.ts.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { USES_RULES_VERSION, type RefKind, type StoreRef, type UseEvent, type UseHow } from "../../src/uses/types";
import {
  ALL_TIME,
  PROMPT,
  SECRET,
  WINDOW,
  appendJsonl,
  at,
  cmdPath,
  load,
  pick,
  retag,
  sandbox,
  skillPath,
  touch,
  writeJsonl,
  writeText,
  type Picked,
} from "./fixtures";
import {
  AGY_SID,
  CLAUDE_SID,
  CODEX_SID,
  GROK_CREATED,
  GROK_SID,
  HERMES_SID,
  OPENCODE_SID,
  PI_SID,
  ZCODE_SID,
  claudeAttachment,
  claudeNoise,
  claudeProjectDir,
  claudeTool,
  grokCall,
  grokDir,
  hermesDb,
  historyEntry,
  seedAgy,
  seedClaude,
  seedCodex,
  seedGrok,
  seedHermes,
  seedOpencode,
  seedPi,
  seedZcode,
  writeGrokSummary,
} from "./stores";

let root: string;
let home: string;
let done: () => void;
beforeEach(() => ({ root, home, done } = sandbox()));
afterEach(() => done());

const ledgerPath = () => join(root, "uses.sqlite");

async function open() {
  return (await load("uses/ledger")).openUseLedger(ledgerPath());
}

/** Run the reader of `store` once into `ledger`. */
async function read(store: StoreRef, ledger: unknown, since = WINDOW.since) {
  const { READERS } = await load("uses/readers");
  return READERS[store.agent](store, since, ledger) as { oldest: string | null; failed: string | null };
}

type Spec = [string, RefKind, string, UseHow, boolean?];
const rows = (agent: string, alias: string, sessionId: string, project: string | null, specs: Spec[]): Picked[] =>
  pick(specs.map(([ts, kind, name, how, loose]) => ({
    host: "", agent, alias, sessionId, ts, project, kind, name, how, loose: loose ?? false,
  })));

const CASES: [string, (home: string) => StoreRef, Picked[]][] = [
  [
    "claude: slash command, hook marker, Skill, Read, sidechain cmd_get",
    (h) => seedClaude(h),
    rows("claude", "clipwx", CLAUDE_SID, "proj-alpha", [
      [at(0), "any", "spb-plan", "typed"],
      [at(1), "cmd", "escalate-context", "typed"],
      [at(2), "any", "debugging", "called"],
      [at(3), "skill", "abw", "read"],
      [at(5), "any", "abw-remote", "called"],
    ]),
  ],
  [
    "codex: developer marker, user emoji, function_call, custom_tool_call exec",
    seedCodex,
    rows("codex", "main", CODEX_SID, "proj-codex", [
      [at(1), "cmd", "escalate-context", "typed"],
      [at(2), "skill", "abw", "typed", true],
      [at(3), "cmd", "codex-cmd", "read"],
      [at(4), "skill", "debugging", "read"],
    ]),
  ],
  [
    "agy: USER_INPUT, SYSTEM_SDK marker, read_file, run_command, call_mcp_tool",
    seedAgy,
    rows("antigravity", "antigravity-cli", AGY_SID, null, [
      [at(0), "any", "spb-plan", "typed"],
      [at(1), "cmd", "escalate-context", "typed"],
      [at(2), "skill", "abw", "read"],
      [at(3), "skill", "debugging", "read"],
      [at(4), "any", "abw-remote", "called"],
    ]),
  ],
  [
    "hermes: user text, skill_view, read_file, terminal, patch",
    seedHermes,
    rows("hermes", "hermes-coder", HERMES_SID, "proj-delta", [
      [at(0), "cmd", "spb-plan", "typed", true],
      [at(1), "any", "debugging", "called"],
      [at(2), "skill", "nomad", "read"],
      [at(3), "cmd", "abw-remote", "read"],
      [at(4), "skill", "edited-one", "edit"],
    ]),
  ],
  [
    "zcode: user text part, Skill, Read, Bash, Edit",
    seedZcode,
    rows("zcode", "main", ZCODE_SID, "proj-zeta", [
      [at(0), "cmd", "spb-plan", "typed", true],
      [at(1), "any", "debugging", "called"],
      [at(2), "skill", "abw", "read"],
      [at(3), "cmd", "abw-remote", "read"],
      [at(4), "skill", "edited-one", "edit"],
    ]),
  ],
  [
    "pi: user text, toolCall read / bash / cmd_palette",
    seedPi,
    rows("pi", "main", PI_SID, "proj-gamma", [
      [at(1), "cmd", "spb-plan", "typed", true],
      [at(2), "skill", "abw", "read"],
      [at(3), "cmd", "abw-remote", "read"],
      [at(4), "any", "escalate-context", "called"],
    ]),
  ],
  [
    "grok: <user_query> only, tool_calls incl. use_tool and search_replace; ts = summary.json created_at",
    seedGrok,
    rows("grok", "main", GROK_SID, "proj-eps", [
      [GROK_CREATED, "any", "spb-plan", "typed"],
      [GROK_CREATED, "skill", "abw", "read"],
      [GROK_CREATED, "cmd", "abw-remote", "read"],
      [GROK_CREATED, "any", "escalate-context", "called"],
      [GROK_CREATED, "skill", "edited-one", "edit"],
    ]),
  ],
  [
    "opencode: user text part, tool parts read / bash / skill",
    seedOpencode,
    rows("opencode", "main", OPENCODE_SID, "proj-beta", [
      [at(0), "skill", "abw", "typed", true],
      [at(1), "skill", "debugging", "read"],
      [at(2), "cmd", "abw-remote", "read"],
      [at(5), "any", "nomad", "called"],
    ]),
  ],
];

describe("one reader per harness", () => {
  for (const [name, seed, want] of CASES) {
    test(`${name}; noise records give nothing; a second run adds nothing`, async () => {
      const store = seed(home);
      const ledger = await open();
      const result = await read(store, ledger);
      expect(result.failed).toBeNull();
      expect(pick(ledger.events(...ALL_TIME))).toEqual(want);
      expect(result.oldest).not.toBeNull();
      expect(Date.parse(result.oldest!)).toBeLessThanOrEqual(Date.parse(want[0].ts));

      const again = await read(store, ledger);
      expect(again.failed).toBeNull();
      expect(pick(ledger.events(...ALL_TIME))).toEqual(want);
      const dump = JSON.stringify(ledger.events(...ALL_TIME));
      expect(dump).not.toContain(PROMPT);
      expect(dump).not.toContain(SECRET);
      ledger.close();
    });
  }

  test("READERS has exactly one entry per harness", async () => {
    const { READERS } = await load("uses/readers");
    expect(Object.keys(READERS).sort()).toEqual(["antigravity", "claude", "codex", "grok", "hermes", "opencode", "pi", "zcode"]);
  });

  test("C4: a session that only lists skills (system prompt, listing, output, brief) -> no use", async () => {
    const projects = join(home, ".claude", "projects");
    writeJsonl(join(claudeProjectDir(projects), "s-noise.jsonl"), claudeNoise("s-noise"));
    const ledger = await open();
    const result = await read({ agent: "claude", alias: "main", root: projects }, ledger);
    expect(result.failed).toBeNull();
    expect(ledger.events(...ALL_TIME)).toEqual([]);
    ledger.close();
  });
});

describe("claude queued_command (A1.4)", () => {
  const SID = "s-queued";
  const queued = (ts: string, prompt: string, attachment: Record<string, unknown> = {}, record: Record<string, unknown> = {}) => ({
    ...claudeAttachment(SID, ts, {
      type: "queued_command",
      prompt,
      source_uuid: "src-1",
      delivery_id: "del-1",
      commandMode: "prompt",
      origin: { kind: "human" },
      timestamp: ts,
      humanTurn: true,
      ...attachment,
    }),
    ...record,
  });

  test("a prompt sent while the agent works is typed text, with the D8 and B5 exclusions", async () => {
    const projects = join(home, ".claude", "projects");
    const meta = (kind: string) => ({ origin: { kind }, isMeta: true, humanTurn: false });
    writeJsonl(join(claudeProjectDir(projects), `${SID}.jsonl`), [
      queued(at(0), `:cmd-pallet-queued-one: ${PROMPT} ${SECRET}`),
      queued(at(1), "/spb-plan go"),
      queued(at(2), "<task-notification>\n:cmd-pallet-noise-task:", {
        commandMode: "task-notification",
        origin: { kind: "task-notification" },
        humanTurn: false,
      }),
      queued(at(3), '<agent-message from="x">\n:cmd-pallet-noise-peer:', meta("peer")),
      queued(at(4), '<cross-session-message from="y">\n/noise-cross', meta("peer")),
      queued(at(5), ":cmd-pallet-noise-coordinator:", { ...meta("coordinator"), commandMode: undefined }, { isSidechain: true }),
      queued(at(6), ":cmd-pallet-noise-side:", {}, { isSidechain: true }),
      queued(at(7), "type `:cmd-pallet-noise-quoted:` later"),
      queued(at(8), "[slack-context v1]\n:cmd-pallet-noise-slack:\n[end slack-context]"),
    ]);
    const store: StoreRef = { agent: "claude", alias: "main", root: projects };
    const want = rows("claude", "main", SID, "proj-alpha", [
      [at(0), "cmd", "queued-one", "typed", true],
      [at(1), "any", "spb-plan", "typed"],
    ]);
    const ledger = await open();
    await read(store, ledger);
    expect(pick(ledger.events(...ALL_TIME))).toEqual(want);
    await read(store, ledger);
    expect(pick(ledger.events(...ALL_TIME))).toEqual(want);
    ledger.close();
  });
});

describe("claude history.jsonl", () => {
  test("a session without transcript gives typed uses; a row that repeats a typed use of the transcript is not added", async () => {
    const store = seedClaude(home);
    writeJsonl(join(home, ".claude-clipwx", "history.jsonl"), [
      historyEntry("s-gone", "2026-11-20T08:00:00.000Z", "/abw-remote now"),
      historyEntry("s-gone", "2026-11-21T08:00:00.000Z", "plain words"),
      historyEntry(CLAUDE_SID, at(0, 30), "/spb-plan again"),
    ]);
    const ledger = await open();
    await read(store, ledger);
    const gone = pick(ledger.events(...ALL_TIME)).filter((e) => e.sessionId === "s-gone");
    expect(gone).toEqual(rows("claude", "clipwx", "s-gone", "proj-alpha", [["2026-11-20T08:00:00.000Z", "any", "abw-remote", "typed"]]));
    expect(pick(ledger.events(...ALL_TIME)).filter((e) => e.sessionId === CLAUDE_SID && e.name === "spb-plan").length).toBe(1);
    await read(store, ledger);
    expect(pick(ledger.events(...ALL_TIME)).filter((e) => e.sessionId === "s-gone").length).toBe(1);
    ledger.close();
  });

  test("an old history entry never moves the oldest date of the store (A3.1)", async () => {
    const store = seedClaude(home);
    writeJsonl(join(home, ".claude-clipwx", "history.jsonl"), [historyEntry("s-old", "2026-07-01T00:00:00.000Z", "/abw-remote")]);
    const ledger = await open();
    expect((await read(store, ledger)).oldest!.slice(0, 10)).toBe("2026-12-20");
    ledger.close();
  });
});

describe("file age and damage", () => {
  test("a file older than since is not read but its days count for oldest (A3.1)", async () => {
    const projects = join(home, ".claude", "projects");
    const old = writeJsonl(join(claudeProjectDir(projects), "s-old.jsonl"), [
      claudeTool("s-old", "2026-12-13T23:00:00.000Z", "Skill", { skill: "noise-old-file" }),
    ]);
    touch(old, "2026-12-14T00:00:00.000Z");
    const now = writeJsonl(join(claudeProjectDir(projects), "s-new.jsonl"), [claudeTool("s-new", at(0), "Skill", { skill: "abw" })]);
    touch(now, at(1));
    const ledger = await open();
    const result = await read({ agent: "claude", alias: "main", root: projects }, ledger, "2026-12-15T00:00:00.000Z");
    expect(result.oldest!.slice(0, 10)).toBe("2026-12-13");
    expect(ledger.events(...ALL_TIME).map((e: UseEvent) => e.name)).toEqual(["abw"]);
    ledger.close();
  });

  test("a bad line does not fail the store", async () => {
    const projects = join(home, ".claude", "projects");
    writeText(
      join(claudeProjectDir(projects), "s-bad.jsonl"),
      `{ "Skill" not json\n${JSON.stringify(claudeTool("s-bad", at(0), "Skill", { skill: "abw" }))}\n`,
    );
    const ledger = await open();
    const result = await read({ agent: "claude", alias: "main", root: projects }, ledger);
    expect(result.failed).toBeNull();
    expect(ledger.events(...ALL_TIME).map((e: UseEvent) => e.name)).toEqual(["abw"]);
    ledger.close();
  });

  for (const agent of ["hermes", "zcode", "opencode"]) {
    test(`broken ${agent} DB -> failed source, no throw`, async () => {
      const path = writeText(join(root, "broken.db"), "this is not a sqlite database ".repeat(20));
      const ledger = await open();
      const result = await read({ agent, alias: "main", root: path }, ledger);
      expect(typeof result.failed).toBe("string");
      expect(result.failed).not.toBe("");
      expect(ledger.events(...ALL_TIME)).toEqual([]);
      ledger.close();
    });
  }
});

describe("grok records have no timestamp", () => {
  test("no summary.json -> file mtime; the first value is kept for later records", async () => {
    const dir = grokDir(home);
    const file = writeJsonl(join(dir, "chat_history.jsonl"), [grokCall("read_file", { target_file: skillPath("abw") })]);
    touch(file, "2026-12-18T07:00:00.000Z");
    const store: StoreRef = { agent: "grok", alias: "main", root: join(home, ".grok", "sessions") };
    const ledger = await open();
    await read(store, ledger);
    appendJsonl(file, [grokCall("run_terminal_command", { command: `cat ${cmdPath("abw-remote")}` })]);
    touch(file, "2026-12-19T07:00:00.000Z");
    await read(store, ledger);
    expect(pick(ledger.events(...ALL_TIME)).map((e) => [e.name, e.ts])).toEqual([
      ["abw", "2026-12-18T07:00:00.000Z"],
      ["abw-remote", "2026-12-18T07:00:00.000Z"],
    ]);
    ledger.close();
  });

  test("summary.json created_at is stored once and reused", async () => {
    const store = seedGrok(home);
    const ledger = await open();
    await read(store, ledger);
    writeGrokSummary(grokDir(home), "2026-12-21T00:00:00.000Z");
    const file = join(grokDir(home), "chat_history.jsonl");
    appendJsonl(file, [grokCall("read_file", { target_file: skillPath("debugging") })]);
    touch(file, at(50));
    await read(store, ledger);
    const events = pick(ledger.events(...ALL_TIME));
    expect(events.length).toBe(6);
    expect([...new Set(events.map((e) => e.ts))]).toEqual([GROK_CREATED]);
    ledger.close();
  });
});

describe("new rules version on a DB store", () => {
  test("events of sessions still in the DB are replaced; events of deleted sessions stay", async () => {
    const view = (session: string, name: string, ts: string) =>
      ({ session, role: "assistant" as const, ts, calls: [["skill_view", { name }] as [string, Record<string, unknown>]] });
    const path = hermesDb(join(home, ".hermes", "state.db"), [{ id: "s-a" }, { id: "s-b" }], [
      view("s-a", "keep-me", at(0)),
      view("s-b", "beta-skill", at(1)),
    ]);
    const store: StoreRef = { agent: "hermes", alias: "main", root: path };
    let ledger = await open();
    await read(store, ledger);
    ledger.close();

    expect(retag(ledgerPath(), "beta-skill", "stale-name")).toBeGreaterThan(0);
    expect(retag(ledgerPath(), USES_RULES_VERSION, "uses-0")).toBeGreaterThan(0);
    const db = new Database(path);
    db.run("DELETE FROM messages WHERE session_id = 's-a'");
    db.run("DELETE FROM sessions WHERE id = 's-a'");
    db.close();

    ledger = await open();
    await read(store, ledger);
    expect(pick(ledger.events(...ALL_TIME)).map((e) => [e.sessionId, e.name])).toEqual([["s-a", "keep-me"], ["s-b", "beta-skill"]]);
    ledger.close();
  });
});

describe("discoverStores", () => {
  const dir = (...p: string[]) => mkdirSync(join(home, ...p), { recursive: true });
  const file = (...p: string[]) => writeText(join(home, ...p), "");

  test("one store per real path, every harness, `.codex-omni-luna` included", async () => {
    dir(".claude", "projects");
    dir(".claude-clipwx", "projects");
    dir(".codex", "sessions");
    dir(".codex-omni-luna", "sessions");
    symlinkSync(join(home, ".codex"), join(home, ".codex-same"));
    dir(".gemini", "antigravity-cli", "brain");
    file(".hermes", "state.db");
    file(".hermes", "profiles", "coder", "state.db");
    file(".zcode", "cli", "db", "db.sqlite");
    dir(".pi", "agent", "sessions");
    dir(".grok", "sessions");
    file(".local", "share", "opencode", "opencode.db");

    const { discoverStores } = await load("uses/readers");
    const got = (discoverStores(home) as StoreRef[])
      .map((s) => [s.agent, s.alias, s.root])
      .sort((a, b) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`));
    const p = (...x: string[]) => join(home, ...x);
    expect(got).toEqual([
      ["antigravity", "antigravity-cli", p(".gemini", "antigravity-cli")],
      ["claude", "clipwx", p(".claude-clipwx", "projects")],
      ["claude", "main", p(".claude", "projects")],
      ["codex", "main", p(".codex", "sessions")],
      ["codex", "omni-luna", p(".codex-omni-luna", "sessions")],
      ["grok", "main", p(".grok", "sessions")],
      ["hermes", "hermes-coder", p(".hermes", "profiles", "coder", "state.db")],
      ["hermes", "main", p(".hermes", "state.db")],
      ["opencode", "main", p(".local", "share", "opencode", "opencode.db")],
      ["pi", "main", p(".pi", "agent", "sessions")],
      ["zcode", "main", p(".zcode", "cli", "db", "db.sqlite")],
    ]);
  });

  test("a missing store is not listed", async () => {
    const { discoverStores } = await load("uses/readers");
    expect(discoverStores(home)).toEqual([]);
    rmSync(home, { recursive: true, force: true });
    expect(discoverStores(home)).toEqual([]);
  });
});
