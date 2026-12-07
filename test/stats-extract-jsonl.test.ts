import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeAdapter } from "../src/adapters/claude";
import { createPiAdapter } from "../src/adapters/pi";
import { createGrokAdapter } from "../src/adapters/grok";
import { extractClaudeStats } from "../src/stats/extract/claude";
import * as claudeExtract from "../src/stats/extract/claude";
import { extractGrokStats } from "../src/stats/extract/grok";
import { extractPiStats } from "../src/stats/extract/pi";
import { createRowCache } from "../src/stats/rowcache";
import type { AdapterSessionStats } from "../src/stats/types";

let root: string;
let prevHome: string | undefined;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-stats-jsonl-")));
  prevHome = process.env.HOME;
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.HOME, { recursive: true });
});
afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

function jsonl(path: string, lines: unknown[]): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
}

function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      keysDeep(x, out);
    }
  }
  return out;
}

const SECRET = "SECRET-PROMPT-TEXT-9f3a";

function claudeFixture(file: string, cwd: string): void {
  jsonl(file, [
    { type: "user", timestamp: "2026-12-01T00:00:00.000Z", cwd, message: { role: "user", content: SECRET } },
    "{ this is not json",
    {
      type: "assistant",
      timestamp: "2026-12-01T00:10:00.000Z",
      cwd,
      message: {
        model: "claude-opus-4",
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 2,
        },
        content: [
          { type: "tool_use", name: "Bash", input: { command: "ls" } },
          { type: "tool_use", name: "mcp__slack__post_message", input: {} },
        ],
      },
    },
    {
      type: "assistant",
      timestamp: "2026-12-01T00:20:00.000Z",
      cwd,
      message: {
        model: "claude-opus-4",
        usage: {
          input_tokens: 20,
          output_tokens: 5,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 3,
        },
        content: [{ type: "tool_use", name: "Skill", input: { skill: "deploy" } }],
      },
    },
  ]);
}

const claudeEntry = { agent: "claude" as const, alias: "main", enabled: true };

describe("extractClaudeStats (T4, G4, G8)", () => {
  test("sums tokens, counts tools/mcp/skills, last model, project via symlink", () => {
    const real = join(root, "real", "proj-x");
    mkdirSync(real, { recursive: true });
    const link = join(root, "link");
    symlinkSync(real, link);
    const file = join(root, "ses_abc.jsonl");
    claudeFixture(file, link);

    const row = extractClaudeStats(file, claudeEntry);
    expect(row.id).toBe("ses_abc");
    expect(row.agent).toBe("claude");
    expect(row.alias).toBe("main");
    expect(row.project).toBe("proj-x");
    expect(row.model).toBe("claude-opus-4");
    expect(row.tokens).toEqual({ total: 40, in: 30, out: 10, cacheRead: 10, cacheWrite: 5 });
    expect(row.tools).toEqual({ Bash: 1, "mcp__slack__post_message": 1, Skill: 1 });
    expect(row.mcp).toEqual({ slack: 1 });
    expect(row.skills).toEqual({ deploy: 1 });
    expect(row.messages).toBe(3);
    expect(row.started).toBe("2026-12-01T00:00:00.000Z");
    expect(row.ended).toBe("2026-12-01T00:20:00.000Z");
    expect(row.activeMs).toBe(1_200_000);
  });

  test("row has no title key and no transcript text; bad lines are skipped", () => {
    const file = join(root, "ses_leak.jsonl");
    claudeFixture(file, root);
    const row = extractClaudeStats(file, claudeEntry);
    expect(keysDeep(row)).not.toContain("title");
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });

  test("file without usage records has tokens null", () => {
    const file = join(root, "ses_nousage.jsonl");
    jsonl(file, [
      { type: "user", timestamp: "2026-12-01T00:00:00.000Z", cwd: root, message: { role: "user", content: "x" } },
      { type: "assistant", timestamp: "2026-12-01T00:01:00.000Z", cwd: root, message: { content: "y" } },
    ]);
    expect(extractClaudeStats(file, claudeEntry).tokens).toBeNull();
  });

  test("single-record session has activeMs null, not 0", () => {
    const file = join(root, "ses_one.jsonl");
    jsonl(file, [{ type: "user", timestamp: "2026-12-01T00:00:00.000Z", cwd: root, message: { role: "user", content: "x" } }]);
    expect(extractClaudeStats(file, claudeEntry).activeMs).toBeNull();
  });
});

describe("claude adapter getSessionStats (T4, G6)", () => {
  test("returns one row per jsonl file", () => {
    const dir = join(root, "claude");
    claudeFixture(join(dir, "a.jsonl"), root);
    claudeFixture(join(dir, "b.jsonl"), root);
    const adapter = createClaudeAdapter({ ...claudeEntry, path: dir });
    expect(typeof adapter.getSessionStats).toBe("function");
    const rows = adapter.getSessionStats!();
    expect(rows.map((r) => r.id).sort()).toEqual(["a", "b"]);
  });

  test("second call on unchanged files makes 0 parser calls", () => {
    const dir = join(root, "claude");
    claudeFixture(join(dir, "a.jsonl"), root);
    claudeFixture(join(dir, "b.jsonl"), root);
    const adapter = createClaudeAdapter({ ...claudeEntry, path: dir });
    expect(typeof adapter.getSessionStats).toBe("function");
    const spy = spyOn(claudeExtract, "extractClaudeStats");
    try {
      adapter.getSessionStats!();
      const first = spy.mock.calls.length;
      expect(first).toBe(2);
      adapter.getSessionStats!();
      expect(spy.mock.calls.length).toBe(first);
    } finally {
      spy.mockRestore();
    }
  });

  test("a changed file is parsed again", () => {
    const dir = join(root, "claude");
    const file = join(dir, "a.jsonl");
    claudeFixture(file, root);
    const adapter = createClaudeAdapter({ ...claudeEntry, path: dir });
    expect(typeof adapter.getSessionStats).toBe("function");
    adapter.getSessionStats!();
    const spy = spyOn(claudeExtract, "extractClaudeStats");
    try {
      writeFileSync(file, readFileOrEmpty(file) + JSON.stringify({ type: "user", timestamp: "2026-12-01T01:00:00.000Z", cwd: root, message: { role: "user", content: "more" } }) + "\n");
      adapter.getSessionStats!();
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

function readFileOrEmpty(p: string): string {
  return existsSync(p) ? require("node:fs").readFileSync(p, "utf8") : "";
}

const piEntry = { agent: "pi" as const, alias: "omp", enabled: true };

function piFixture(file: string, cwd: string, withModelChange = true): void {
  jsonl(file, [
    { type: "session", id: "pi-1", timestamp: "2026-12-02T00:00:00.000Z", cwd },
    ...(withModelChange ? [{ type: "model_change", timestamp: "2026-12-02T00:00:01.000Z", modelId: "gpt-x" }] : []),
    { type: "message", timestamp: "2026-12-02T00:01:00.000Z", message: { role: "user", content: SECRET } },
    {
      type: "message",
      timestamp: "2026-12-02T00:02:00.000Z",
      message: {
        role: "assistant",
        model: withModelChange ? undefined : "m2",
        usage: { input: 10, output: 5, totalTokens: 15 },
        content: [
          { type: "toolCall", name: "read", arguments: { path: "/h/.pi/agent/skills/x/SKILL.md" } },
          { type: "toolCall", name: "bash", arguments: { command: "ls" } },
        ],
      },
    },
  ]);
}

describe("extractPiStats (T4)", () => {
  test("header cwd, model_change model, usage, toolCall names, skills from SKILL.md reads", () => {
    const real = join(root, "pi-proj");
    mkdirSync(real);
    const file = join(root, "s1", "events.jsonl");
    piFixture(file, real);
    const row = extractPiStats(file, piEntry);
    expect(row.agent).toBe("pi");
    expect(row.alias).toBe("omp");
    expect(row.project).toBe("pi-proj");
    expect(row.model).toBe("gpt-x");
    expect(row.tokens?.total).toBe(15);
    expect(row.tokens?.in).toBe(10);
    expect(row.tokens?.out).toBe(5);
    expect(row.tools).toEqual({ read: 1, bash: 1 });
    expect(row.skills).toEqual({ x: 1 });
    expect(keysDeep(row)).not.toContain("title");
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });

  test("without model_change the assistant message.model is used", () => {
    const file = join(root, "s2", "events.jsonl");
    piFixture(file, root, false);
    expect(extractPiStats(file, piEntry).model).toBe("m2");
  });

  test("pi adapter exposes getSessionStats", () => {
    piFixture(join(root, "pi", "s1", "events.jsonl"), root);
    const adapter = createPiAdapter(piEntry, { defaultPath: join(root, "pi") });
    expect(typeof adapter.getSessionStats).toBe("function");
    const rows = adapter.getSessionStats!();
    expect(rows.length).toBe(1);
    expect(rows[0].agent).toBe("pi");
  });
});

function grokFixture(base: string, withChat: boolean): string {
  const dir = join(base, encodeURIComponent("/home/proj"), "0198f000-0000-7000-8000-0000000000aa");
  mkdirSync(dir, { recursive: true });
  const cwd = join(base, "grok-proj");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(
    join(dir, "summary.json"),
    JSON.stringify({
      info: { id: "g1", cwd },
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-03T01:00:00Z",
      generated_title: SECRET,
      session_summary: SECRET,
    }),
  );
  if (withChat) {
    writeFileSync(
      join(dir, "chat_history.jsonl"),
      JSON.stringify({ role: "user", content: SECRET }) + "\n" +
        JSON.stringify({ role: "assistant", content: "ok", tool_calls: [{ function: { name: "bash" } }] }) + "\n",
    );
  }
  return dir;
}

describe("extractGrokStats (T4, A2)", () => {
  const entry = { agent: "grok" as const, alias: "grok", enabled: true };

  test("project from summary.json info.cwd; tokens null when chat history has no usage", () => {
    const dir = grokFixture(root, true);
    const row = extractGrokStats(dir, entry);
    expect(row.agent).toBe("grok");
    expect(row.project).toBe("grok-proj");
    expect(row.tokens).toBeNull();
    expect(keysDeep(row)).not.toContain("title");
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });

  test("missing chat_history.jsonl keeps model and tokens null (never throws)", () => {
    const dir = grokFixture(join(root, "nochat"), false);
    const row = extractGrokStats(dir, entry);
    expect(row.tokens).toBeNull();
    expect(row.model).toBeNull();
  });

  test("grok adapter exposes getSessionStats", () => {
    grokFixture(join(root, "gr"), true);
    const adapter = createGrokAdapter(entry, { defaultPath: join(root, "gr") });
    expect(typeof adapter.getSessionStats).toBe("function");
    expect(adapter.getSessionStats!().length).toBe(1);
  });
});

describe("createRowCache (T4, G6, G8)", () => {
  const row: AdapterSessionStats = {
    id: "a",
    agent: "claude",
    alias: "main",
    project: "p",
    model: "m",
    started: null,
    ended: null,
    messages: 1,
    activeMs: null,
    tokens: null,
    tools: null,
    mcp: null,
    skills: null,
  };

  test("get returns undefined for unknown fingerprint, set then get returns the row", () => {
    const cache = createRowCache(join(root, "cache"));
    expect(cache.get("fp1")).toBeUndefined();
    cache.set("fp1", row);
    expect(cache.get("fp1")).toEqual(row);
  });

  test("flush persists: a new cache over the same dir reads the row", async () => {
    const dir = join(root, "cache");
    const a = createRowCache(dir);
    a.set("fp1", row);
    await a.flush();
    expect(createRowCache(dir).get("fp1")).toEqual(row);
  });

  test("every file written is mode 0600", async () => {
    const dir = join(root, "cache");
    const a = createRowCache(dir);
    a.set("fp1", row);
    await a.flush();
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});
