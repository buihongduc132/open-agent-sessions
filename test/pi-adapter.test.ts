import { afterAll, describe, expect, test } from "bun:test";
import { createPiAdapter } from "../src/adapters/pi";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const listCacheDir = mkdtempSync(join(tmpdir(), "oas-pi-test-cache-"));
afterAll(() => rmSync(listCacheDir, { recursive: true, force: true }));

describe("Pi Adapter", () => {
  const tmpDir = join(tmpdir(), "oas-pi-test-" + process.pid);

  test("listSessions returns sessions from directory structure", () => {
    // Setup mock directory structure
    const session1Dir = join(tmpDir, "session1");
    mkdirSync(session1Dir, { recursive: true });
    
    const now = new Date().toISOString();
    const event = {
      type: "message",
      timestamp: now,
      message: {
        role: "user",
        content: "Hello Pi"
      }
    };
    writeFileSync(join(session1Dir, "events.jsonl"), JSON.stringify(event) + "\n");

    const adapter = createPiAdapter(
      { agent: "pi", alias: "pi-test", enabled: true },
      { defaultPath: tmpDir, listCacheDir }
    );

    const sessions = adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe("session1");
    expect(sessions[0].title).toBe("Hello Pi");
    expect(sessions[0].agent).toBe("pi");

    // Cleanup
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("getSessionDetail returns messages", async () => {
    mkdirSync(tmpDir, { recursive: true });
    const session1Dir = join(tmpDir, "session1");
    mkdirSync(session1Dir, { recursive: true });
    
    const now = new Date().toISOString();
    const event1 = {
      type: "message",
      id: "msg1",
      timestamp: now,
      message: {
        role: "user",
        content: "Hello Pi"
      }
    };
    const event2 = {
      type: "message",
      id: "msg2",
      timestamp: now,
      message: {
        role: "assistant",
        content: "Hello human"
      }
    };
    writeFileSync(join(session1Dir, "events.jsonl"), JSON.stringify(event1) + "\n" + JSON.stringify(event2) + "\n");

    const adapter = createPiAdapter(
      { agent: "pi", alias: "pi-test", enabled: true },
      { defaultPath: tmpDir, listCacheDir }
    );

    const detail = await adapter.getSessionDetail("session1", {});
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages[0].role).toBe("user");
    expect(detail.messages[0].parts[0].text).toBe("Hello Pi");
    expect(detail.messages[1].role).toBe("assistant");
    expect(detail.messages[1].parts[0].text).toBe("Hello human");

    // Cleanup
    rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("pi adapter: getSessionStats hook (oas-dashboard item 13)", () => {
  test("exposes getSessionStats", () => {
    const dir = mkdtempSync(join(tmpdir(), "oas-test-pi-stats-"));
    mkdirSync(join(dir, "s1"), { recursive: true });
    writeFileSync(join(dir, "s1", "events.jsonl"), JSON.stringify({ type: "message", message: { role: "user", content: "x" } }) + "\n");
    try {
      const adapter = createPiAdapter({ agent: "pi", alias: "pi-test", enabled: true }, { defaultPath: dir, listCacheDir });
      expect(typeof adapter.getSessionStats).toBe("function");
      expect(adapter.listSessions()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
