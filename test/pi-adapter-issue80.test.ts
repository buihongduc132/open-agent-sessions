/**
 * Pi Adapter — Issue #80 (RED PHASE)
 *
 * Covers E1-E4 from flow/plans/2026-12-24_oas-80-pi-parent-and-bounded-read.md:
 *   E1 [U1]: Message/event `parentId` is intra-session DAG linking, NOT `parentSessionId`.
 *   E2 [U1]: `session.parentSession` on `type: "session"` header sets `parentSessionId`.
 *   E3 [U2]: Bounded read in `getSessionDetail` / `parsePiMessages` (no `readFileSync`,
 *            streaming selection modes, 16 MiB cap on unbounded `{}`) and
 *            `bin/oas list --agent pi --with-snippet --format json` passes `mode: "all_no_tools"`.
 *   E4 [U3]: `searchSessions({ text })` streams `.jsonl` files inside `dirPath`.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPiAdapter } from "../src/adapters/pi";

type PiEntry = { agent: "pi"; alias: string; enabled: boolean };

const REPO_ROOT = resolve(import.meta.dir, "..");
const TMP = join(tmpdir(), "oas-pi-issue80-test-" + process.pid);
const CACHE = TMP + "-cache";

function makeAdapter() {
  return createPiAdapter(
    { agent: "pi", alias: "pi-issue80", enabled: true } satisfies PiEntry,
    { defaultPath: TMP, listCacheDir: CACHE }
  );
}

function seedEvents(
  sessionId: string,
  events: Array<Record<string, unknown>>,
  fileName = "events.jsonl"
): string {
  const dir = join(TMP, sessionId);
  mkdirSync(dir, { recursive: true });
  const body = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
  const filePath = join(dir, fileName);
  writeFileSync(filePath, body);
  return filePath;
}

const ISO_NOW = "2024-01-01T00:00:00.000Z";

describe("Pi Adapter — Issue #80 (RED)", () => {
  beforeEach(() => {
    rmSync(TMP, { recursive: true, force: true });
    rmSync(CACHE, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
  });

  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true });
    rmSync(CACHE, { recursive: true, force: true });
  });

  // --- E1 [U1]: intra-session parentId must NOT set parentSessionId --------

  test("E1: message/event parentId does not set parentSessionId", () => {
    seedEvents("s1", [
      { type: "session", version: 3, id: "s1", timestamp: ISO_NOW },
      { type: "model_change", id: "e1", parentId: null, timestamp: ISO_NOW },
      {
        type: "message",
        id: "m1",
        parentId: "e1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: { role: "user", content: "hello" },
      },
    ]);

    const sessions = makeAdapter().listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe("s1");
    expect(sessions[0].parentSessionId).toBeUndefined();
  });

  // --- E2 [U1]: session.parentSession sets parentSessionId -----------------

  test("E2: session header parentSession sets parentSessionId", () => {
    seedEvents("s-child", [
      {
        type: "session",
        version: 3,
        id: "s-child",
        timestamp: ISO_NOW,
        parentSession: "parent-s0",
      },
      {
        type: "message",
        id: "m1",
        parentId: "e1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: { role: "user", content: "forked child" },
      },
    ]);

    const sessions = makeAdapter().listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].parentSessionId).toBe("parent-s0");
  });

  // --- E3 [U2]: bounded read in parsePiMessages + --with-snippet -----------

  test("E3a: src/adapters/pi.ts does not use readFileSync", () => {
    const piSource = readFileSync(join(REPO_ROOT, "src/adapters/pi.ts"), "utf8");
    expect(piSource).not.toContain("readFileSync");
  });

  test("E3b: getSessionDetail bounds memory on >20 MiB pi JSONL across modes", async () => {
    const dir = join(TMP, "s-large");
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, "session.jsonl");

    // Build > 20 MiB JSONL: 220 messages * ~100 KiB each (~22 MiB)
    const payload = "x".repeat(100 * 1024);
    const lines: string[] = [
      JSON.stringify({ type: "session", version: 3, id: "s-large", timestamp: ISO_NOW }),
    ];
    const totalMessages = 220;
    for (let i = 0; i < totalMessages; i++) {
      lines.push(
        JSON.stringify({
          type: "message",
          id: `m-${i}`,
          parentId: i === 0 ? null : `m-${i - 1}`,
          timestamp: new Date(Date.parse(ISO_NOW) + i * 1000).toISOString(),
          message: {
            role: i % 2 === 0 ? "user" : "assistant",
            content: [
              { type: "text", text: `msg-${i}` },
              { type: "tool", tool: "bash", state: { output: payload } },
            ],
          },
        })
      );
    }
    writeFileSync(filePath, lines.join("\n") + "\n");

    const adapter = makeAdapter();

    const lastOnly = await adapter.getSessionDetail("s-large", { mode: "last_message" });
    expect(lastOnly).not.toBeNull();
    expect(lastOnly!.messages).toHaveLength(1);
    expect(lastOnly!.messages![0].id).toBe(`m-${totalMessages - 1}`);

    const firstOne = await adapter.getSessionDetail("s-large", {
      selection: { mode: "first", count: 1 },
    });
    expect(firstOne!.messages).toHaveLength(1);
    expect(firstOne!.messages![0].id).toBe("m-0");

    const lastTwo = await adapter.getSessionDetail("s-large", {
      selection: { mode: "last", count: 2 },
    });
    expect(lastTwo!.messages).toHaveLength(2);
    expect(lastTwo!.messages!.map((m) => m.id)).toEqual([
      `m-${totalMessages - 2}`,
      `m-${totalMessages - 1}`,
    ]);

    // Unbounded `{}` must cap accumulated messages at <= 16 MiB
    const unbounded = await adapter.getSessionDetail("s-large", {});
    expect(unbounded).not.toBeNull();
    const serializedBytes = Buffer.byteLength(JSON.stringify(unbounded!.messages ?? []), "utf8");
    expect(serializedBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
    expect(unbounded!.messages!.length).toBeLessThan(totalMessages);
  });

  test("E3c: bin/oas list --agent pi --with-snippet --format json uses all_no_tools and succeeds on large tool output", () => {
    const binOas = readFileSync(join(REPO_ROOT, "bin/oas"), "utf8");
    expect(binOas).toContain('mode: "all_no_tools"');

    seedEvents("s-snippet", [
      { type: "session", version: 3, id: "s-snippet", timestamp: ISO_NOW },
      {
        type: "message",
        id: "m1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "first user prompt for snippet" }],
        },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2024-01-01T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "done" },
            { type: "tool", tool: "bash", state: { output: "y".repeat(2 * 1024 * 1024) } },
          ],
        },
      },
    ]);

    const cliDir = join(TMP, "cli-env");
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(
      join(cliDir, "oas.config.yaml"),
      `agents:\n  - agent: pi\n    alias: pi-cli\n    enabled: true\n    path: ${TMP}\n`
    );

    const res = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "bin/oas"), "list", "--agent", "pi", "--with-snippet", "--format", "json"],
      {
        cwd: cliDir,
        env: { ...process.env, HOME: cliDir, XDG_CACHE_HOME: CACHE },
        encoding: "utf8",
      }
    );

    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as Array<{ id: string; snippet?: string }>;
    const row = parsed.find((s) => s.id === "s-snippet");
    expect(row).toBeDefined();
    expect(row?.snippet).toBe("first user prompt for snippet | done");
  });

  // --- E4 [U3]: searchSessions streams .jsonl files in dirPath -------------

  test("E4: searchSessions finds pi session when needle-xyz is in .jsonl file", () => {
    seedEvents("s-match", [
      { type: "session", version: 3, id: "s-match", timestamp: ISO_NOW },
      {
        type: "message",
        id: "m1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: { role: "user", content: "unrelated title" },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2024-01-01T00:00:02.000Z",
        message: { role: "assistant", content: "found needle-xyz in body" },
      },
    ]);

    seedEvents("s-other", [
      { type: "session", version: 3, id: "s-other", timestamp: ISO_NOW },
      {
        type: "message",
        id: "m1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: { role: "user", content: "nothing relevant here" },
      },
    ]);

    const hits = makeAdapter().searchSessions({ text: "needle-xyz" });
    expect(hits.map((s) => s.id)).toEqual(["s-match"]);
  });
});
