/** RED: quota snapshot (R9) and attribution (R6). Modules: src/usage/quota.ts, src/usage/attribute.ts. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BOARD, QUOTA_AT, RESET_5H, RESET_7D, captureStderr, ledger, load, quotaFile, tmp, writeText } from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

describe("readQuotaSnapshot", () => {
  const read = async (path: string) => (await load("usage/quota")).readQuotaSnapshot(path, "main2");

  test("one window per (src, group, ref, w); paired fields add none; capturedAt = at", async () => {
    const path = quotaFile(join(root, "snapshot.json"));
    const q = await read(path);
    expect(q).toMatchObject({ host: "main2", path, capturedAt: QUOTA_AT, unavailable: { Gemini: 18 } });
    expect(q.windows.length).toBe(3); // 4 rows, 1 exact repeat
    const byKey = Object.fromEntries(q.windows.map((w: any) => [`${w.source}/${w.window}`, w]));
    expect(Object.keys(byKey).sort()).toEqual(["agy/5h", "claude-cli/5h", "claude-cli/7d"]);
    expect(byKey["claude-cli/5h"]).toEqual({
      host: "main2", provider: "Claude", source: "claude-cli", group: null, account: "acct-1", window: "5h",
      leftPct: 40, resetAt: RESET_5H, observedAt: QUOTA_AT, stale: false,
    });
    expect(byKey["claude-cli/7d"]).toMatchObject({ leftPct: 70, resetAt: RESET_7D });
    expect(byKey["agy/5h"]).toMatchObject({ group: "pro", leftPct: 0, stale: true });
  });

  test("missing or unreadable file -> null plus a stderr line", async () => {
    const mod = await load("usage/quota");
    const cap = captureStderr();
    try {
      expect(mod.readQuotaSnapshot(join(root, "nope.json"), "main2")).toBeNull();
      expect(mod.readQuotaSnapshot(writeText(join(root, "bad.json"), "{not json"), "main2")).toBeNull();
    } finally {
      cap.stop();
    }
    expect(cap.lines.length).toBeGreaterThanOrEqual(2);
  });
});

describe("attribution", () => {
  const mod = () => load("usage/attribute");

  test("readLedgerLinks globs app-*/ledger.sqlite3; links are [sessionId, channel:thread_ts] oldest first", async () => {
    ledger(root, "app-cc", [["sess-a", "C1", "111.1"], ["sess-a", "C9", "999.9"]]);
    ledger(root, "app-agy", [["sess-b", "C2", "222.2"]]);
    ledger(root, "other", [["sess-z", "C3", "333.3"]]); // not app-*
    const r = (await mod()).readLedgerLinks(root);
    expect(r.files).toBe(2);
    expect(r.links.length).toBe(3);
    expect(r.links.filter((l: string[]) => l[0] === "sess-a").map((l: string[]) => l[1])).toEqual(["C1:111.1", "C9:999.9"]);
    expect(r.links).toContainEqual(["sess-b", "C2:222.2"]);
  });

  test("readBoardSnapshot: parsed object, or null when missing", async () => {
    const m = await mod();
    expect(m.readBoardSnapshot(writeText(join(root, "b.json"), JSON.stringify(BOARD)))).toEqual(BOARD);
    const cap = captureStderr();
    try {
      expect(m.readBoardSnapshot(join(root, "nope.json"))).toBeNull();
    } finally {
      cap.stop();
    }
  });

  test("first linked thread in board -> ticket number + first sorted topic tag", async () => {
    const links = new Map([["sess-a", ["C1:111.1", "C9:999.9"]]]);
    expect((await mod()).attributeTicket("sess-a", links, BOARD)).toEqual({ ticket: "BHD-7", topic: "topic:alpha" });
  });

  test("link without board entry (or no board) -> thread key, no topic; no link -> nulls", async () => {
    const m = await mod();
    const links = new Map([["sess-b", ["C2:222.2"]]]);
    expect(m.attributeTicket("sess-b", links, BOARD)).toEqual({ ticket: "C2:222.2", topic: null });
    expect(m.attributeTicket("sess-b", links, null)).toEqual({ ticket: "C2:222.2", topic: null });
    expect(m.attributeTicket("sess-none", links, BOARD)).toEqual({ ticket: null, topic: null });
  });
});
