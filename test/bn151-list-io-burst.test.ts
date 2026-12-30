import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCodexAdapter } from "../src/adapters/codex";
import { createHermesAdapter } from "../src/adapters/hermes";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeCodexJsonl(filePath: string, lines: unknown[]): void {
  const payload = lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
  writeFileSync(filePath, payload, "utf8");
}

function createCodexStateSqlite(
  dbPath: string,
  rows: Array<{
    id: string;
    title: string;
    created_at: number;
    updated_at: number;
    model?: string | null;
    cwd?: string;
    rollout_path?: string;
  }>
): void {
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        model TEXT,
        cwd TEXT NOT NULL,
        rollout_path TEXT DEFAULT ''
      );
      CREATE INDEX idx_threads_updated_at ON threads(updated_at DESC, id DESC);
    `);
    const stmt = db.prepare(
      "INSERT INTO threads (id, title, created_at, updated_at, model, cwd, rollout_path) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    for (const row of rows) {
      stmt.run(
        row.id,
        row.title,
        row.created_at,
        row.updated_at,
        row.model ?? "gpt-5",
        row.cwd ?? "/tmp/project",
        row.rollout_path ?? ""
      );
    }
  } finally {
    db.close();
  }
}

function createTestHermesDb(): Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, user_id TEXT, model TEXT,
      model_config TEXT, system_prompt TEXT, parent_session_id TEXT,
      started_at REAL NOT NULL, ended_at REAL, end_reason TEXT,
      message_count INTEGER DEFAULT 0, tool_call_count INTEGER DEFAULT 0,
      input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
      cache_read_tokens INTEGER DEFAULT 0, cache_write_tokens INTEGER DEFAULT 0,
      reasoning_tokens INTEGER DEFAULT 0, billing_provider TEXT,
      billing_base_url TEXT, billing_mode TEXT, estimated_cost_usd REAL,
      actual_cost_usd REAL, cost_status TEXT, cost_source TEXT,
      pricing_version TEXT, title TEXT,
      FOREIGN KEY (parent_session_id) REFERENCES sessions(id)
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
      role TEXT NOT NULL, content TEXT, tool_call_id TEXT,
      tool_calls TEXT, tool_name TEXT, timestamp REAL NOT NULL,
      token_count INTEGER, finish_reason TEXT, reasoning TEXT,
      reasoning_details TEXT, codex_reasoning_items TEXT
    );
  `);
  return db;
}

describe("BN-151: codex sibling SQLite auto-discovery", () => {
  test("listSessions reads from sibling state_5.sqlite when path is sessions directory", () => {
    const codexHome = makeTempDir("oas-bn151-codex-");
    const sessionsDir = join(codexHome, "sessions");
    const nestedDir = join(sessionsDir, "2026", "01", "01");
    mkdirSync(nestedDir, { recursive: true });

    // Distinct JSONL session that must NOT be read when sibling state_5.sqlite is valid
    writeCodexJsonl(join(nestedDir, "s1.jsonl"), [
      {
        timestamp: "2026-01-01T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-jsonl-only",
          timestamp: "2026-01-01T00:00:00Z",
          title: "JSONL Session Title",
        },
      },
    ]);

    const createdSec = 1767225600; // 2026-01-01T00:00:00Z
    const updatedSec = 1767229200; // 2026-01-01T01:00:00Z
    createCodexStateSqlite(join(codexHome, "state_5.sqlite"), [
      {
        id: "cx-sqlite-1",
        title: "SQLite Thread Title",
        created_at: createdSec,
        updated_at: updatedSec,
      },
    ]);

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: sessionsDir,
    });

    const listed = adapter.listSessions();
    expect(listed.map((s) => s.id)).toEqual(["cx-sqlite-1"]);
    expect(listed[0]?.title).toBe("SQLite Thread Title");
    expect(listed[0]?.updated_at).toBe(new Date(updatedSec * 1000).toISOString());
  });

  test("listSessionsByTimeRange reads from sibling state_5.sqlite when path is sessions directory", () => {
    const codexHome = makeTempDir("oas-bn151-codex-range-");
    const sessionsDir = join(codexHome, "sessions");
    const nestedDir = join(sessionsDir, "2026", "01", "01");
    mkdirSync(nestedDir, { recursive: true });

    writeCodexJsonl(join(nestedDir, "s1.jsonl"), [
      {
        timestamp: "2026-01-01T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-jsonl-only",
          timestamp: "2026-01-01T00:00:00Z",
          title: "JSONL Session Title",
        },
      },
    ]);

    const createdSec = 1767225600;
    const updatedSec = 1767229200;
    createCodexStateSqlite(join(codexHome, "state_5.sqlite"), [
      {
        id: "cx-sqlite-1",
        title: "SQLite Thread Title",
        created_at: createdSec,
        updated_at: updatedSec,
      },
    ]);

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: sessionsDir,
    });

    const ranged = adapter.listSessionsByTimeRange!({ since: 0, limit: 0 });
    expect(ranged.map((s) => s.id)).toEqual(["cx-sqlite-1"]);
    expect(ranged[0]?.title).toBe("SQLite Thread Title");
    expect(ranged[0]?.updated_at).toBe(new Date(updatedSec * 1000).toISOString());
  });

  test("falls back cleanly to JSONL scan when sibling state_5.sqlite is corrupt", () => {
    const codexHome = makeTempDir("oas-bn151-codex-corrupt-");
    const sessionsDir = join(codexHome, "sessions");
    const nestedDir = join(sessionsDir, "2026", "01", "01");
    mkdirSync(nestedDir, { recursive: true });

    writeCodexJsonl(join(nestedDir, "s1.jsonl"), [
      {
        timestamp: "2026-01-01T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-jsonl-fallback",
          timestamp: "2026-01-01T00:00:00Z",
          title: "Fallback JSONL Title",
        },
      },
      {
        timestamp: "2026-01-01T00:30:00Z",
        type: "response_item",
        payload: { role: "user", content: [{ type: "input_text", text: "Hello fallback" }] },
      },
    ]);

    writeFileSync(join(codexHome, "state_5.sqlite"), "not a valid sqlite database", "utf8");

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: sessionsDir,
    });

    const listed = adapter.listSessions();
    expect(listed.map((s) => s.id)).toEqual(["cx-jsonl-fallback"]);
    expect(listed[0]?.title).toBe("Fallback JSONL Title");

    const ranged = adapter.listSessionsByTimeRange!({ since: 0, limit: 50 });
    expect(ranged.map((s) => s.id)).toEqual(["cx-jsonl-fallback"]);
  });

  test("single .jsonl file rootPath skips sibling SQLite discovery", () => {
    const codexHome = makeTempDir("oas-bn151-codex-file-");
    const singleFile = join(codexHome, "s1.jsonl");

    writeCodexJsonl(singleFile, [
      {
        timestamp: "2026-01-02T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-single-jsonl",
          timestamp: "2026-01-02T00:00:00Z",
          title: "Direct Single JSONL",
        },
      },
    ]);

    // Sibling state_5.sqlite in the exact same parent directory
    createCodexStateSqlite(join(codexHome, "state_5.sqlite"), [
      {
        id: "cx-sqlite-ignored",
        title: "Must Not Be Read For Single File",
        created_at: 1767312000,
        updated_at: 1767315600,
      },
    ]);

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: singleFile,
    });

    const listed = adapter.listSessions();
    expect(listed.map((s) => s.id)).toEqual(["cx-single-jsonl"]);
    expect(listed[0]?.title).toBe("Direct Single JSONL");

    const ranged = adapter.listSessionsByTimeRange!({ since: 0, limit: 50 });
    expect(ranged.map((s) => s.id)).toEqual(["cx-single-jsonl"]);
  });

  test("explicit corrupt .sqlite rootPath still throws", () => {
    const codexHome = makeTempDir("oas-bn151-codex-explicit-corrupt-");
    const corruptDb = join(codexHome, "state_5.sqlite");
    writeFileSync(corruptDb, "corrupt sqlite bytes", "utf8");

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: corruptDb,
    });

    expect(() => adapter.listSessions()).toThrow();
    expect(() => adapter.listSessionsByTimeRange!({ since: 0, limit: 0 })).toThrow();
  });

  test("getSessionDetail resolves via sibling state_5.sqlite rollout_path when path is sessions directory", async () => {
    const codexHome = makeTempDir("oas-bn151-codex-detail-");
    const sessionsDir = join(codexHome, "sessions");
    const nestedDir = join(sessionsDir, "2026", "01", "01");
    const rolloutDir = join(codexHome, "rollouts");
    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(rolloutDir, { recursive: true });

    // Decoy JSONL inside sessions/ — does NOT contain cx-sqlite-detail
    writeCodexJsonl(join(nestedDir, "decoy.jsonl"), [
      {
        timestamp: "2026-01-01T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-decoy-only",
          timestamp: "2026-01-01T00:00:00Z",
          title: "Decoy JSONL",
        },
      },
    ]);

    // Actual rollout JSONL referenced by state_5.sqlite (outside sessions/)
    const rolloutPath = join(rolloutDir, "cx-sqlite-detail.jsonl");
    writeCodexJsonl(rolloutPath, [
      {
        timestamp: "2026-01-03T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-sqlite-detail",
          timestamp: "2026-01-03T00:00:00Z",
          title: "Rollout JSONL Title",
        },
      },
      {
        timestamp: "2026-01-03T00:01:00Z",
        type: "response_item",
        payload: { role: "user", content: [{ type: "input_text", text: "Hello from rollout" }] },
      },
      {
        timestamp: "2026-01-03T00:02:00Z",
        type: "response_item",
        payload: { role: "assistant", content: [{ type: "output_text", text: "Reply from rollout" }] },
      },
    ]);

    const createdSec = 1767398400; // 2026-01-03T00:00:00Z
    const updatedSec = 1767398520; // 2026-01-03T00:02:00Z
    createCodexStateSqlite(join(codexHome, "state_5.sqlite"), [
      {
        id: "cx-sqlite-detail",
        title: "SQLite Detail Title",
        created_at: createdSec,
        updated_at: updatedSec,
        rollout_path: rolloutPath,
      },
    ]);

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: sessionsDir,
    });

    const detail = await adapter.getSessionDetail!("cx-sqlite-detail", { mode: "all" });
    expect(detail.id).toBe("cx-sqlite-detail");
    expect(detail.title).toBe("SQLite Detail Title");
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages![0]?.role).toBe("user");
    expect(detail.messages![0]?.parts[0]).toEqual({ type: "text", text: "Hello from rollout" });
    expect(detail.messages![1]?.role).toBe("assistant");
    expect(detail.messages![1]?.parts[0]).toEqual({ type: "text", text: "Reply from rollout" });
  });

  test("getSessionDetail falls back cleanly to JSONL scan when sibling state_5.sqlite is corrupt", async () => {
    const codexHome = makeTempDir("oas-bn151-codex-detail-corrupt-");
    const sessionsDir = join(codexHome, "sessions");
    const nestedDir = join(sessionsDir, "2026", "01", "01");
    mkdirSync(nestedDir, { recursive: true });

    writeCodexJsonl(join(nestedDir, "s1.jsonl"), [
      {
        timestamp: "2026-01-04T00:00:00Z",
        type: "session_meta",
        payload: {
          id: "cx-jsonl-detail-fallback",
          timestamp: "2026-01-04T00:00:00Z",
          title: "Fallback Detail Title",
        },
      },
      {
        timestamp: "2026-01-04T00:05:00Z",
        type: "response_item",
        payload: { role: "user", content: [{ type: "input_text", text: "Fallback detail message" }] },
      },
    ]);

    writeFileSync(join(codexHome, "state_5.sqlite"), "not a valid sqlite database", "utf8");

    const adapter = createCodexAdapter({
      agent: "codex",
      alias: "default",
      enabled: true,
      path: sessionsDir,
    });

    const detail = await adapter.getSessionDetail!("cx-jsonl-detail-fallback", { mode: "all" });
    expect(detail.id).toBe("cx-jsonl-detail-fallback");
    expect(detail.title).toBe("Fallback Detail Title");
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages![0]?.parts[0]).toEqual({ type: "text", text: "Fallback detail message" });
  });
});

describe("BN-151: hermes batched listing (no N+1)", () => {
  function setupHermesFixture() {
    const db = createTestHermesDb();
    const insertSession = db.prepare(
      "INSERT INTO sessions (id, source, model, title, parent_session_id, started_at, ended_at, message_count, tool_call_count) VALUES (?, 'cli', 'test-model', ?, NULL, ?, ?, ?, 0)"
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)"
    );

    // 25 sessions with title IS NULL and ended_at IS NULL
    for (let i = 1; i <= 25; i++) {
      const sid = `open-${String(i).padStart(2, "0")}`;
      const startedAt = 1700000000 + i * 100;
      const firstUserTs = startedAt + 10;
      const latestMsgTs = startedAt + 50;

      insertSession.run(sid, null, startedAt, null, 3);
      insertMessage.run(sid, "assistant", `ignored system greeting ${i}`, startedAt + 5);
      insertMessage.run(sid, "user", `First user prompt ${i}`, firstUserTs);
      insertMessage.run(sid, "assistant", `Latest reply ${i}`, latestMsgTs);
    }

    // 5 sessions with non-null title and non-null ended_at
    for (let i = 1; i <= 5; i++) {
      const sid = `closed-${String(i).padStart(2, "0")}`;
      const startedAt = 1700010000 + i * 100;
      const endedAt = startedAt + 80;

      insertSession.run(sid, `Explicit Title ${i}`, startedAt, endedAt, 2);
      insertMessage.run(sid, "user", `Ignored user message ${i}`, startedAt + 10);
      insertMessage.run(sid, "assistant", `Closed reply ${i}`, startedAt + 40);
    }

    const adapter = createHermesAdapter(
      { agent: "hermes", alias: "default", enabled: true },
      { dbPath: db }
    );

    let queryCount = 0;
    let inQuery = false;
    const origQuery = db.query.bind(db);
    const origPrepare = db.prepare.bind(db);
    db.query = ((...args: Parameters<Database["query"]>) => {
      if (inQuery) return origQuery(...args);
      inQuery = true;
      queryCount += 1;
      try {
        return origQuery(...args);
      } finally {
        inQuery = false;
      }
    }) as Database["query"];
    db.prepare = ((...args: Parameters<Database["prepare"]>) => {
      if (inQuery) return origPrepare(...args);
      inQuery = true;
      queryCount += 1;
      try {
        return origPrepare(...args);
      } finally {
        inQuery = false;
      }
    }) as Database["prepare"];

    const assertAll30 = (sessions: ReturnType<typeof adapter.listSessions>) => {
      expect(sessions).toHaveLength(30);
      const byId = new Map(sessions.map((s) => [s.id, s]));

      for (let i = 1; i <= 25; i++) {
        const sid = `open-${String(i).padStart(2, "0")}`;
        const expectedUpdated = new Date((1700000000 + i * 100 + 50) * 1000).toISOString();
        const s = byId.get(sid);
        expect(s).toBeDefined();
        expect(s?.title).toBe(`First user prompt ${i}`);
        expect(s?.updated_at).toBe(expectedUpdated);
      }

      for (let i = 1; i <= 5; i++) {
        const sid = `closed-${String(i).padStart(2, "0")}`;
        const expectedUpdated = new Date((1700010000 + i * 100 + 80) * 1000).toISOString();
        const s = byId.get(sid);
        expect(s).toBeDefined();
        expect(s?.title).toBe(`Explicit Title ${i}`);
        expect(s?.updated_at).toBe(expectedUpdated);
      }

      for (let i = 1; i < sessions.length; i++) {
        expect(sessions[i - 1].updated_at >= sessions[i].updated_at).toBe(true);
      }
    };

    return {
      db,
      adapter,
      assertAll30,
      resetCount: () => {
        queryCount = 0;
      },
      getCount: () => queryCount,
    };
  }

  test("listSessions batches title + latest timestamp in <= 5 SQL queries", () => {
    const { db, adapter, assertAll30, resetCount, getCount } = setupHermesFixture();
    try {
      resetCount();
      const listed = adapter.listSessions();
      const count = getCount();
      assertAll30(listed);
      expect(count).toBeLessThanOrEqual(5);
    } finally {
      db.close();
    }
  });

  test("listSessionsByTimeRange batches title + latest timestamp in <= 5 SQL queries", () => {
    const { db, adapter, assertAll30, resetCount, getCount } = setupHermesFixture();
    try {
      resetCount();
      const ranged = adapter.listSessionsByTimeRange!({ since: 0, limit: 0 });
      const count = getCount();
      assertAll30(ranged);
      expect(count).toBeLessThanOrEqual(5);
    } finally {
      db.close();
    }
  });
});
