/**
 * RED: plan Amendment A4 rules A4.1 (readers) and A4.4: a store on a network disk is neither opened, listed nor
 * stat-ed. The "network disk" is `<temp>/nfs`, named as nfs4 in the injected mount table; stores are linked into it.
 * With `answers` false nothing exists there, so a plain file call finds nothing.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { StoreRef, UseSource, UsesPayload } from "../../../src/uses/types";
import { WINDOW, at, below, load, mountTable, sandbox, skillPath, writeJsonl, writeText } from "../fixtures";
import {
  claudeProjectDir, claudeTool, codexLine, grokCall, grokDir, hermesDb, historyEntry, partsDb, seedAgy, seedClaude,
  seedCodex, seedGrok, seedHermes, seedOpencode, seedPi, seedZcode, textPart,
} from "../stores";

let root: string;
let home: string;
let done: () => void;
beforeEach(() => ({ root, home, done } = sandbox()));
afterEach(() => done());

const SKIP = "on a network disk, not read";
const nfs = () => join(root, "nfs");

function recorded() {
  const calls: string[] = [];
  const io = {
    mounts: () => mountTable([[nfs(), "nfs4"]]),
    lstat: (p: string) => (calls.push(p), lstatSync(p)),
    readlink: (p: string) => (calls.push(p), readlinkSync(p)),
  };
  return { io, calls };
}

async function local(): Promise<{ p: UsesPayload; touched: string[] }> {
  const { io, calls } = recorded();
  const p: UsesPayload = (await load("uses/collect")).collectLocalUses(home, "bhd-main4", WINDOW, { io });
  return { p, touched: below(calls, nfs()) };
}

/** `path` (under home) becomes a link into the network disk. */
function toNetwork(rel: string, answers: boolean): void {
  const path = join(home, rel);
  const target = join(nfs(), basename(path));
  if (answers) {
    mkdirSync(nfs(), { recursive: true });
    renameSync(path, target);
  } else rmSync(path, { recursive: true, force: true });
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

const sourceOf = (p: UsesPayload, name: string): UseSource => p.sources.find((s) => s.source === name)!;
const eventsOf = (p: UsesPayload, source: string) => p.events.filter((e) => `${e.agent}:${e.alias}` === source);
const skipped = (name: string) => ({
  host: "bhd-main4", source: name, oldest: null, typedOldest: null, events: 0, failed: SKIP,
});
const readFine = (p: UsesPayload, name: string) => {
  expect(sourceOf(p, name).failed).toBeNull();
  expect(sourceOf(p, name).events).toBeGreaterThan(0);
};

describe("A4.4 a store linked to a network disk", () => {
  const cases: [string, (h: string) => StoreRef, string, string][] = [
    ["pi sessions dir", seedPi, ".pi/agent/sessions", "pi:main"],
    ["~/.pi itself", seedPi, ".pi", "pi:main"],
    ["claude projects dir", seedClaude, ".claude-clipwx/projects", "claude:clipwx"],
    ["codex dir", seedCodex, ".codex", "codex:main"],
    ["hermes profile dir", seedHermes, ".hermes/profiles/coder", "hermes:hermes-coder"],
    ["grok sessions dir", seedGrok, ".grok/sessions", "grok:main"],
    ["antigravity dir", seedAgy, ".gemini/antigravity-cli", "antigravity:antigravity-cli"],
    ["opencode DB file", seedOpencode, ".local/share/opencode/opencode.db", "opencode:main"],
    ["zcode DB file", seedZcode, ".zcode/cli/db/db.sqlite", "zcode:main"],
  ];
  for (const [name, seed, rel, source] of cases) {
    for (const answers of [true, false]) {
      test(`${name} (${answers ? "disk answers" : "nothing to see there"}) -> failed source, the others are read`, async () => {
        seed(home);
        const other = source.startsWith("claude:") ? (seedOpencode(home), "opencode:main") : (seedClaude(home), "claude:clipwx");
        toNetwork(rel, answers);
        const { p, touched } = await local();
        expect(sourceOf(p, source)).toEqual(skipped(source));
        expect(eventsOf(p, source)).toEqual([]);
        readFine(p, other);
        expect(touched).toEqual([]);
      });
    }
  }

  test("no fallback to ~/.pi/sessions when ~/.pi/agent/sessions is on a network disk", async () => {
    writeJsonl(join(home, ".pi", "sessions", "--p--", "old.jsonl"), [
      { type: "session", id: "s-fallback", timestamp: at(0), cwd: "/nonexistent-oas/proj-gamma" },
      { type: "message", timestamp: at(1), message: { role: "user", content: [{ type: "text", text: ":cli-skill-abw: go" }] } },
    ]);
    toNetwork(".pi/agent/sessions", false);
    const { p, touched } = await local();
    expect(p.sources).toEqual([skipped("pi:main")]);
    expect(p.events).toEqual([]);
    expect(touched).toEqual([]);
  });

  test("hermes profiles dir on a network disk -> one failed hermes source; ~/.hermes/state.db is read", async () => {
    seedHermes(home);
    hermesDb(join(home, ".hermes", "state.db"), [{ id: "s-main" }], [
      { session: "s-main", role: "assistant", ts: at(0), calls: [["skill_view", { name: "abw" }]] },
    ]);
    toNetwork(".hermes/profiles", false);
    const { p, touched } = await local();
    readFine(p, "hermes:main");
    const others = p.sources.filter((s) => s.source !== "hermes:main");
    expect(others.map((s) => [s.source.startsWith("hermes:"), s.oldest, s.events, s.failed])).toEqual([[true, null, 0, SKIP]]);
    expect(touched).toEqual([]);
  });

  test("a link to another local dir is read as before", async () => {
    seedPi(home);
    const path = join(home, ".pi", "agent", "sessions");
    renameSync(path, join(root, "local-sessions"));
    symlinkSync(join(root, "local-sessions"), path);
    const { p } = await local();
    readFine(p, "pi:main");
  });

  test("a store that moved to a network disk keeps its ledger uses and proves no date", async () => {
    seedClaude(home);
    const before = (await local()).p;
    expect(eventsOf(before, "claude:clipwx").length).toBe(5);
    toNetwork(".claude-clipwx/projects", false);
    const { p, touched } = await local();
    expect(sourceOf(p, "claude:clipwx")).toEqual({ ...skipped("claude:clipwx"), events: 5 });
    expect(touched).toEqual([]);
  });
});

describe("A4.4 claude history.jsonl on a network disk", () => {
  const history = () => writeJsonl(join(home, ".claude", "history.jsonl"), [historyEntry("s-hist", at(0), "/spb-plan now")]);

  for (const answers of [true, false]) {
    test(`store without a transcript (${answers ? "disk answers" : "nothing to see there"}) -> skipped, not read`, async () => {
      history();
      writeText(join(home, ".claude", "projects", ".keep"), "");
      seedOpencode(home);
      toNetwork(".claude/history.jsonl", answers);
      const { p, touched } = await local();
      const s = sourceOf(p, "claude:main");
      expect([s.oldest, s.typedOldest, s.events]).toEqual([null, null, 0]);
      expect(s.failed).toContain(SKIP);
      readFine(p, "opencode:main");
      expect(touched).toEqual([]);
    });
  }

  test("transcripts beside it are still read; the source says what was not", async () => {
    history();
    writeJsonl(join(claudeProjectDir(join(home, ".claude", "projects")), "s-t.jsonl"), [
      claudeTool("s-t", at(1), "Skill", { skill: "abw" }),
    ]);
    toNetwork(".claude/history.jsonl", true);
    const { p, touched } = await local();
    expect(p.events.map((e) => [e.sessionId, e.name])).toEqual([["s-t", "abw"]]);
    expect(sourceOf(p, "claude:main").typedOldest).toBeNull();
    expect(sourceOf(p, "claude:main").failed).toContain(SKIP);
    expect(touched).toEqual([]);
  });
});

describe("A4.1 every reader names a session on a network disk from the path", () => {
  test("claude (transcript, history), codex, grok, hermes, opencode, pi, zcode", async () => {
    const cwd = join(nfs(), "worktrees", "slack-board", "wt1", "src");
    const claude = join(home, ".claude", "projects");
    writeJsonl(join(claudeProjectDir(claude), "s-cl.jsonl"), [claudeTool("s-cl", at(0), "Skill", { skill: "abw" }, { cwd })]);
    writeJsonl(join(home, ".claude", "history.jsonl"), [{ ...historyEntry("s-hist", at(1), "/spb-plan"), project: cwd }]);
    writeJsonl(join(home, ".codex", "sessions", "rollout-s-cx.jsonl"), [
      codexLine(at(0), "session_meta", { id: "s-cx", session_id: "s-cx", timestamp: at(0), cwd }),
      codexLine(at(1), "response_item", { type: "message", role: "user", content: [{ type: "input_text", text: ":cli-skill-abw: go" }] }),
    ]);
    const grok = grokDir(home);
    writeText(join(grok, "summary.json"), JSON.stringify({ info: { cwd }, created_at: at(0) }));
    writeJsonl(join(grok, "chat_history.jsonl"), [grokCall("read_file", { target_file: skillPath("abw") })]);
    writeJsonl(join(home, ".pi", "agent", "sessions", "--p--", "s-pi.jsonl"), [
      { type: "session", id: "s-pi", timestamp: at(0), cwd },
      { type: "message", timestamp: at(1), message: { role: "user", content: [{ type: "text", text: ":cli-skill-abw: go" }] } },
    ]);
    const hermes = hermesDb(join(home, ".hermes", "state.db"), [{ id: "s-he" }], [
      { session: "s-he", role: "assistant", ts: at(0), calls: [["skill_view", { name: "abw" }]] },
    ]);
    const db = new Database(hermes);
    db.run("UPDATE sessions SET cwd = ?", [cwd]);
    db.close();
    const msg = [{ role: "user" as const, ts: at(0), parts: [textPart(":cli-skill-abw: go")] }];
    partsDb(join(home, ".zcode", "cli", "db", "db.sqlite"), "s-zc", cwd, msg);
    partsDb(join(home, ".local", "share", "opencode", "opencode.db"), "s-oc", cwd, msg);

    const { p, touched } = await local();
    expect(p.events.map((e) => [e.agent, e.sessionId, e.project]).sort()).toEqual([
      ["claude", "s-cl", "slack-board"],
      ["claude", "s-hist", "slack-board"],
      ["codex", "s-cx", "slack-board"],
      ["grok", basename(grok), "slack-board"],
      ["hermes", "s-he", "slack-board"],
      ["opencode", "s-oc", "slack-board"],
      ["pi", "s-pi", "slack-board"],
      ["zcode", "s-zc", "slack-board"],
    ]);
    expect(touched).toEqual([]);
  });
});
