import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractCodexStats } from "../src/stats/extract/codex";
import { extractHermesStats } from "../src/stats/extract/hermes";
import { extractOpencodeStats } from "../src/stats/extract/opencode";
import { extractZcodeStats } from "../src/stats/extract/zcode";
import type { AgentEntry } from "../src/config/types";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-stats-sql-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const SECRET = "SECRET-TITLE-TEXT-77aa";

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

/** Collects everything written to stderr (console.error + process.stderr.write). */
function captureStderr<T>(fn: () => T): { result: T; lines: string[] } {
  const lines: string[] = [];
  const w = spyOn(process.stderr, "write").mockImplementation(((s: string | Uint8Array) => {
    lines.push(String(s));
    return true;
  }) as never);
  const e = spyOn(console, "error").mockImplementation(((...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  }) as never);
  try {
    const result = fn();
    return { result, lines };
  } finally {
    w.mockRestore();
    e.mockRestore();
  }
}

function sha(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

function nonEmpty(lines: string[]): string[] {
  return lines.map((l) => l.trim()).filter((l) => l.length > 0);
}

const iso = (sec: number) => new Date(sec * 1000).toISOString();

// ---------------------------------------------------------------- codex
function codexDb(path: string, cwd: string): void {
  const db = new Database(path);
  db.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    cwd TEXT NOT NULL, title TEXT NOT NULL, tokens_used INTEGER NOT NULL DEFAULT 0, model TEXT)`);
  db.run(`INSERT INTO threads VALUES ('t1', ?, 1796000000, 1796003600, ?, ?, 123, 'gpt-5.5')`, [
    join(path, "..", "no-such-rollout.jsonl"),
    cwd,
    SECRET,
  ]);
  db.close();
}

describe("extractCodexStats (T5, A1)", () => {
  const entry = { agent: "codex", alias: "cx", enabled: true } as AgentEntry;

  test("maps threads: project, model, total-only tokens, ISO times, tools null by default", () => {
    const cwd = join(root, "cx-proj");
    mkdirSync(cwd);
    const db = join(root, "state_5.sqlite");
    codexDb(db, cwd);
    const rows = extractCodexStats(db, entry);
    expect(rows.length).toBe(1);
    const r = rows[0];
    expect(r.id).toBe("t1");
    expect(r.agent).toBe("codex");
    expect(r.alias).toBe("cx");
    expect(r.project).toBe("cx-proj");
    expect(r.model).toBe("gpt-5.5");
    expect(r.tokens).toEqual({ total: 123, in: null, out: null, cacheRead: null, cacheWrite: null });
    expect(r.started).toBe(iso(1796000000));
    expect(r.ended).toBe(iso(1796003600));
    expect(r.tools).toBeNull();
    expect(r.mcp).toBeNull();
    expect(r.skills).toBeNull();
    expect(keysDeep(r)).not.toContain("title");
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  test("never writes to the database file", () => {
    const db = join(root, "state_5.sqlite");
    codexDb(db, root);
    const before = sha(db);
    extractCodexStats(db, entry);
    expect(sha(db)).toBe(before);
  });

  test("missing DB gives [] and exactly one stderr line, no throw", () => {
    const { result, lines } = captureStderr(() => extractCodexStats(join(root, "absent.sqlite"), entry));
    expect(result).toEqual([]);
    expect(nonEmpty(lines).length).toBe(1);
  });

  test("locked DB gives [] and one stderr line, no throw", () => {
    const path = join(root, "locked.sqlite");
    codexDb(path, root);
    const holder = new Database(path);
    holder.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    try {
      const { result, lines } = captureStderr(() => extractCodexStats(path, entry));
      expect(result).toEqual([]);
      expect(nonEmpty(lines).length).toBe(1);
    } finally {
      holder.close();
    }
  });
});

// ---------------------------------------------------------------- hermes
function hermesDb(path: string, cwd: string): void {
  const db = new Database(path);
  db.exec(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT, started_at REAL NOT NULL, ended_at REAL,
    message_count INTEGER DEFAULT 0, tool_call_count INTEGER DEFAULT 0, tool_names TEXT,
    input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
    cache_read_tokens INTEGER DEFAULT 0, cache_write_tokens INTEGER DEFAULT 0,
    cwd TEXT, title TEXT);
  CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT, timestamp REAL NOT NULL);`);
  const ins = db.prepare(
    `INSERT INTO sessions (id, source, model, started_at, ended_at, message_count, tool_call_count, tool_names,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cwd, title)
     VALUES (?, 'cli', 'glm-5.3', ?, ?, ?, ?, 'abc123', ?, ?, ?, ?, ?, ?)`,
  );
  ins.run("s-real", 1796000000, 1796003600, 8, 3, 100, 50, 7, 2, cwd, SECRET);
  ins.run("s-zero", 1796000000, 1796003600, 4, 5, 0, 0, 0, 0, cwd, SECRET);
  db.close();
}

describe("extractHermesStats (T5, G2)", () => {
  const entry = { agent: "hermes", alias: "h", enabled: true } as AgentEntry;

  test("maps sessions: project, model, tokens, messages, tool call total", () => {
    const cwd = join(root, "h-proj");
    mkdirSync(cwd);
    const db = join(root, "state.db");
    hermesDb(db, cwd);
    const rows = extractHermesStats(db, entry);
    const real = rows.find((r) => r.id === "s-real")!;
    expect(real.agent).toBe("hermes");
    expect(real.project).toBe("h-proj");
    expect(real.model).toBe("glm-5.3");
    expect(real.tokens).toEqual({ total: 150, in: 100, out: 50, cacheRead: 7, cacheWrite: 2 });
    expect(real.messages).toBe(8);
    expect(real.started).toBe(iso(1796000000));
    expect(Object.values(real.tools ?? {}).reduce((a, b) => a + b, 0)).toBe(3);
    expect(keysDeep(rows)).not.toContain("title");
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });

  test("zero tokens with tool_call_count > 0 means not recorded: tokens null", () => {
    const db = join(root, "state.db");
    hermesDb(db, root);
    const zero = extractHermesStats(db, entry).find((r) => r.id === "s-zero")!;
    expect(zero.tokens).toBeNull();
  });

  test("never writes to the database file; missing DB gives [] + one stderr line", () => {
    const db = join(root, "state.db");
    hermesDb(db, root);
    const before = sha(db);
    extractHermesStats(db, entry);
    expect(sha(db)).toBe(before);
    const { result, lines } = captureStderr(() => extractHermesStats(join(root, "absent.db"), entry));
    expect(result).toEqual([]);
    expect(nonEmpty(lines).length).toBe(1);
  });

  test("not-a-database file gives [] and does not throw", () => {
    const junk = join(root, "junk.db");
    writeFileSync(junk, "this is not sqlite");
    const { result } = captureStderr(() => extractHermesStats(junk, entry));
    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------- zcode
function zcodeDb(path: string, dir: string): void {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE session (id text primary key, project_id text not null, parent_id text, slug text not null,
      directory text not null, title text not null, version text not null, time_created integer not null,
      time_updated integer not null, task_type text not null default 'interactive', time_archived integer);
    CREATE TABLE message (id text primary key, session_id text not null, time_created integer not null,
      time_updated integer not null, data text not null, sequence integer);
    CREATE TABLE part (id text primary key, message_id text not null, session_id text not null,
      time_created integer not null, time_updated integer not null, data text not null, sequence integer);
    CREATE TABLE tool_usage (id text primary key, session_id text not null, tool_call_id text not null,
      tool_name text not null, status text not null, started_at integer not null);`);
  db.run(`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated)
          VALUES ('z1','p','z1',?,?, '1', 1796000000000, 1796003600000)`, [dir, SECRET]);
  db.run(`INSERT INTO message VALUES ('m1','z1',1796000000000,1796000000000,?,1)`, [
    JSON.stringify({ role: "assistant", model: { modelID: "glm-5", providerID: "z" } }),
  ]);
  const tu = db.prepare(`INSERT INTO tool_usage VALUES (?, 'z1', ?, ?, 'completed', 1796000001000)`);
  ["Bash", "Bash", "Bash", "Read"].forEach((name, i) => tu.run(`u${i}`, `c${i}`, name));
  db.close();
}

describe("extractZcodeStats (T5)", () => {
  const entry = { agent: "zcode", alias: "z", enabled: true } as AgentEntry;

  test("maps session: project, model from message.data, tools from tool_usage, tokens null", () => {
    const dir = join(root, "z-proj");
    mkdirSync(dir);
    const db = join(root, "db.sqlite");
    zcodeDb(db, dir);
    const rows = extractZcodeStats(db, entry);
    expect(rows.length).toBe(1);
    const r = rows[0];
    expect(r.id).toBe("z1");
    expect(r.agent).toBe("zcode");
    expect(r.project).toBe("z-proj");
    expect(r.model).toBe("glm-5");
    expect(r.tokens).toBeNull();
    expect(r.tools).toEqual({ Bash: 3, Read: 1 });
    expect(r.started).toBe(iso(1796000000));
    expect(r.ended).toBe(iso(1796003600));
    expect(keysDeep(r)).not.toContain("title");
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  test("missing DB gives [] + one stderr line; DB bytes unchanged after a read", () => {
    const db = join(root, "db.sqlite");
    zcodeDb(db, root);
    const before = sha(db);
    extractZcodeStats(db, entry);
    expect(sha(db)).toBe(before);
    const { result, lines } = captureStderr(() => extractZcodeStats(join(root, "absent.sqlite"), entry));
    expect(result).toEqual([]);
    expect(nonEmpty(lines).length).toBe(1);
  });
});

// ---------------------------------------------------------------- opencode
function opencodeDb(path: string, dir: string): void {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL,
      directory TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL, model TEXT,
      tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER,
      tokens_cache_read INTEGER, tokens_cache_write INTEGER,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`);
  db.run(`INSERT INTO project VALUES ('p1', ?, 1, 1)`, [dir]);
  db.run(
    `INSERT INTO session VALUES ('o1','p1',NULL,'o1',?,?, '1','claude-sonnet',40,10,5,7,3,1796000000000,1796003600000)`,
    [dir, SECRET],
  );
  db.run(`INSERT INTO message VALUES ('m1','o1',1796000000000,1796000000000,'{"role":"assistant"}')`);
  const part = db.prepare(`INSERT INTO part VALUES (?, 'm1', 'o1', 1796000001000, 1796000001000, ?)`);
  part.run("pa", JSON.stringify({ type: "tool", tool: "bash", state: { status: "completed" } }));
  part.run("pb", JSON.stringify({ type: "tool", tool: "bash", state: { status: "completed" } }));
  part.run("pc", JSON.stringify({ type: "tool", tool: "read", state: { status: "completed" } }));
  part.run("pd", JSON.stringify({ type: "text", text: SECRET }));
  db.close();
}

describe("extractOpencodeStats (T5)", () => {
  const entry = {
    agent: "opencode",
    alias: "oc",
    enabled: true,
    storage: { mode: "db" },
  } as AgentEntry;

  test("maps session: project, model, token columns, tool parts; no text leaks", () => {
    const dir = join(root, "oc-proj");
    mkdirSync(dir);
    const db = join(root, "opencode.db");
    opencodeDb(db, dir);
    const rows = extractOpencodeStats(db, entry);
    expect(rows.length).toBe(1);
    const r = rows[0];
    expect(r.id).toBe("o1");
    expect(r.agent).toBe("opencode");
    expect(r.project).toBe("oc-proj");
    expect(r.model).toBe("claude-sonnet");
    expect(r.tokens?.in).toBe(40);
    expect(r.tokens?.out).toBe(10);
    expect(r.tokens?.cacheRead).toBe(7);
    expect(r.tokens?.cacheWrite).toBe(3);
    expect(r.tokens?.total ?? 0).toBeGreaterThanOrEqual(50);
    expect(r.tools).toEqual({ bash: 2, read: 1 });
    expect(r.started).toBe(iso(1796000000));
    expect(keysDeep(r)).not.toContain("title");
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  test("DB bytes unchanged after a read; missing DB gives [] + one stderr line", () => {
    const db = join(root, "opencode.db");
    opencodeDb(db, root);
    const before = sha(db);
    extractOpencodeStats(db, entry);
    expect(sha(db)).toBe(before);
    const { result, lines } = captureStderr(() => extractOpencodeStats(join(root, "absent.db"), entry));
    expect(result).toEqual([]);
    expect(nonEmpty(lines).length).toBe(1);
  });
});

describe("codex rollout benchmark (T5 step 5, opt-in)", () => {
  test.skipIf(!process.env.OAS_STATS_BENCH)("bench: rollout tool extraction stays under 5 s per 1000 threads", () => {
    const home = process.env.HOME ?? "";
    const db = join(home, ".codex", "state_5.sqlite");
    const entry = { agent: "codex", alias: "bench", enabled: true } as AgentEntry;
    const t0 = performance.now();
    const rows = extractCodexStats(db, entry, { rolloutTools: true });
    const perThousandMs = ((performance.now() - t0) / Math.max(rows.length, 1)) * 1000;
    console.log(`BENCH codex rolloutTools: ${rows.length} threads, ${perThousandMs.toFixed(0)} ms / 1000`);
    expect(perThousandMs).toBeLessThan(5000);
  });
});
