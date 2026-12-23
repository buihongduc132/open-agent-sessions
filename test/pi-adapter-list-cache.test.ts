/**
 * Pi adapter list digest cache + line streaming (issue #71).
 * Plan: flow/plans/2026-12-23-oas71-pi-list-cache.md
 *
 * Everything (sessions and cache) lives in a per-test temp dir.
 * "Not re-read" is proven with chmod 000, so those cases are skipped for root.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as fsUtils from "../src/adapters/fs-utils";
import { createPiAdapter } from "../src/adapters/pi";
import { fileFingerprint } from "../src/stats/extract/common";

const ISO_A = "2024-01-01T00:00:00.000Z";
const ISO_B = "2024-01-02T00:00:00.000Z";
const ISO_C = "2024-01-03T00:00:00.000Z";
const ALIAS = "pi-lc";
const asRoot = process.getuid?.() === 0;

let root: string;
let sessions: string;
let cacheDir: string;
let cacheFile: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "oas-pi-lc-"));
  sessions = join(root, "sessions");
  cacheDir = join(root, "cache");
  cacheFile = join(cacheDir, "list", `pi-${ALIAS}`, "rows.json");
  mkdirSync(sessions, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A new instance each call, so a cache hit can only come from disk. */
function adapter() {
  return createPiAdapter(
    { agent: "pi", alias: ALIAS, enabled: true },
    { defaultPath: sessions, listCacheDir: cacheDir }
  );
}

function msg(role: string, text: string, timestamp?: string, parentId?: string): string {
  return JSON.stringify({
    type: "message",
    ...(timestamp ? { timestamp } : {}),
    ...(parentId ? { parentId } : {}),
    message: { role, content: text },
  });
}

function seed(sessionId: string, file: string, lines: string[]): string {
  const path = join(sessions, sessionId, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n") + "\n");
  return path;
}

function cacheKeys(): string[] {
  if (!existsSync(cacheFile)) return [];
  return Object.keys(JSON.parse(readFileSync(cacheFile, "utf8")));
}

// ---------------------------------------------------------------------------
// forEachJsonlLine
// ---------------------------------------------------------------------------

describe("forEachJsonlLine", () => {
  function streamed(content: string): string[] {
    const path = join(root, "stream.jsonl");
    writeFileSync(path, content);
    const lines: string[] = [];
    fsUtils.forEachJsonlLine(path, (line: string) => {
      lines.push(line);
    });
    return lines;
  }

  /** Same lines, same order, as splitJsonlLines of the whole file. Keeps failure output small. */
  function expectSameLines(content: string): void {
    const got = streamed(content);
    const want = fsUtils.splitJsonlLines(content);
    expect(got.length).toBe(want.length);
    expect(want.findIndex((line, i) => got[i] !== line)).toBe(-1);
  }

  test("CRLF, blank and whitespace-only lines, padding, BOM, no final newline, empty file", () => {
    expectSameLines('﻿{"a":1}\r\n\r\n   \n\t{"b":2}  \r\n\n{"c":"x\ry"}\n{"last":true}');
    expectSameLines("");
    expectSameLines("\n\r\n\n");
    expectSameLines("only");
  });

  test("multibyte characters survive chunk edges (multi-megabyte input)", () => {
    // 9-byte unit (2 + 3 + 4) is odd, so power-of-two edges land inside characters.
    const unit = "é€😀";
    for (const prefix of ["", "a", "ab"]) {
      expectSameLines(`${prefix}${unit.repeat(400_000)}\n${unit}\n`);
      expectSameLines(prefix + `${unit.repeat(11)}\n`.repeat(35_000));
    }
  });

  test("CRLF split across chunk edges (multi-megabyte input)", () => {
    expectSameLines("x\r\n".repeat(1_100_000));
  });

  test("a line longer than any chunk is delivered whole", () => {
    const long = "L".repeat(8 * 1024 * 1024);
    expectSameLines(`head\n${long}\ntail`);
  });

  test("reads in chunks: a change to the unread tail is seen", () => {
    const path = join(root, "live.jsonl");
    const body = "first\n" + `${"x".repeat(99)}\n`.repeat(80_000);
    writeFileSync(path, `${body}tail-old\n`);

    let count = 0;
    let last = "";
    fsUtils.forEachJsonlLine(path, (line: string) => {
      count += 1;
      last = line;
      if (count === 1) {
        const fd = openSync(path, "r+");
        writeSync(fd, "tail-new\n", Buffer.byteLength(body));
        closeSync(fd);
      }
    });

    expect(count).toBe(80_002);
    expect(last).toBe("tail-new");
  });
});

// ---------------------------------------------------------------------------
// digest cache
// ---------------------------------------------------------------------------

describe("pi adapter list digest cache", () => {
  test.skipIf(asRoot)("unchanged file is not re-read by the next listSessions", () => {
    const file = seed("s1", "e.jsonl", [msg("user", "cached title", ISO_A), msg("assistant", "ok", ISO_B)]);
    const first = adapter().listSessions();
    chmodSync(file, 0o000);

    const second = adapter().listSessions();
    expect(second).toEqual(first);
    expect(second[0].title).toBe("cached title");
    expect(second[0].message_count).toBe(2);
  });

  test.skipIf(asRoot)("unchanged file is not re-read by searchSessions (title match)", () => {
    const file = seed("s1", "e.jsonl", [msg("user", "needle title", ISO_A)]);
    adapter().listSessions();
    chmodSync(file, 0o000);

    const found = adapter().searchSessions!({ text: "needle" });
    expect(found.map((s) => s.title)).toEqual(["needle title"]);
  });

  test.skipIf(asRoot)("multi-file session served from cache keeps the merged summary", () => {
    const sessHeader = (parentSession: string) =>
      JSON.stringify({ type: "session", version: 3, id: "multi", parentSession });
    const files = [
      seed("multi", "a.jsonl", [msg("assistant", "hello", ISO_B)]),
      seed("multi", "b.jsonl", [sessHeader("parent-first"), msg("user", "first user text", ISO_A)]),
      seed("multi", "c.jsonl", [sessHeader("parent-later"), msg("user", "later user text", ISO_C)]),
    ];
    const expected = {
      id: "multi",
      title: "first user text",
      message_count: 3,
      created_at: ISO_A,
      updated_at: ISO_C,
      parentSessionId: "parent-first",
    };
    expect(adapter().listSessions()[0]).toMatchObject(expected);
    for (const file of files) chmodSync(file, 0o000);

    expect(adapter().listSessions()[0]).toMatchObject(expected);
  });

  test.skipIf(asRoot)("appended file is re-read, its unchanged sibling is not", () => {
    const unchanged = seed("s1", "a.jsonl", [msg("user", "title from a", ISO_A)]);
    const growing = seed("s1", "b.jsonl", [msg("assistant", "one", ISO_A)]);
    expect(adapter().listSessions()[0].message_count).toBe(2);
    chmodSync(unchanged, 0o000);
    appendFileSync(growing, msg("assistant", "two", ISO_C) + "\n");

    const [session] = adapter().listSessions();
    expect(session.message_count).toBe(3);
    expect(session.title).toBe("title from a");
    expect(session.updated_at).toBe(ISO_C);
  });

  test("same size with a new mtime is a cache miss", () => {
    const file = seed("s1", "e.jsonl", [msg("user", "title one", ISO_A)]);
    utimesSync(file, new Date(ISO_A), new Date(ISO_A));
    expect(adapter().listSessions()[0].title).toBe("title one");
    expect(cacheKeys()).toHaveLength(1);

    seed("s1", "e.jsonl", [msg("user", "title two", ISO_A)]);
    utimesSync(file, new Date(ISO_B), new Date(ISO_B));
    expect(adapter().listSessions()[0].title).toBe("title two");
  });

  test.skipIf(asRoot)("session without timestamps still follows the directory mtime when cached", () => {
    const file = seed("s1", "e.jsonl", [msg("user", "no time")]);
    const dir = dirname(file);
    utimesSync(dir, new Date(ISO_A), new Date(ISO_A));
    expect(adapter().listSessions()[0].created_at).toBe(ISO_A);
    chmodSync(file, 0o000);
    utimesSync(dir, new Date(ISO_C), new Date(ISO_C));

    const [session] = adapter().listSessions();
    expect(session.created_at).toBe(ISO_C);
    expect(session.updated_at).toBe(ISO_C);
    expect(session.message_count).toBe(1);
  });

  test("cache file is <listCacheDir>/list/pi-<alias>/rows.json, mode 0600, own parser version", () => {
    const file = seed("s1", "e.jsonl", [msg("user", "t", ISO_A)]);
    adapter().listSessions();

    expect(existsSync(cacheFile)).toBe(true);
    expect(statSync(cacheFile).mode & 0o777).toBe(0o600);
    expect(cacheKeys()).toHaveLength(1);
    // Not the stats row-cache fingerprint: the digest cache is versioned on its own.
    expect(cacheKeys()).not.toContain(fileFingerprint(file));
  });

  test("without listCacheDir the cache goes to $XDG_CACHE_HOME/oas", () => {
    seed("s1", "e.jsonl", [msg("user", "t", ISO_A)]);
    const xdg = join(root, "xdg");
    const previous = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = xdg;
    try {
      createPiAdapter(
        { agent: "pi", alias: ALIAS, enabled: true },
        { defaultPath: sessions }
      ).listSessions();
    } finally {
      if (previous === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = previous;
    }
    expect(existsSync(join(xdg, "oas", "list", `pi-${ALIAS}`, "rows.json"))).toBe(true);
  });

  test("corrupt cache is treated as empty and rewritten", () => {
    seed("s1", "e.jsonl", [msg("user", "real title", ISO_A)]);
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile, "{not json");

    expect(adapter().listSessions()[0].title).toBe("real title");
    expect(() => JSON.parse(readFileSync(cacheFile, "utf8"))).not.toThrow();
    expect(cacheKeys()).toHaveLength(1);
  });

  test.skipIf(asRoot)("unwritable cache dir: rows are returned and stderr says why", () => {
    seed("s1", "e.jsonl", [msg("user", "still listed", ISO_A)]);
    mkdirSync(cacheDir, { recursive: true });
    chmodSync(cacheDir, 0o500);
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(adapter().listSessions().map((s) => s.title)).toEqual(["still listed"]);
      expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toMatch(/cache/i);
    } finally {
      stderr.mockRestore();
      chmodSync(cacheDir, 0o700);
    }
  });

  test("a complete listSessions walk drops deleted files", () => {
    seed("keep", "e.jsonl", [msg("user", "keep", ISO_A)]);
    const gone = seed("gone", "e.jsonl", [msg("user", "gone", ISO_B)]);
    adapter().listSessions();
    expect(cacheKeys()).toHaveLength(2);

    rmSync(gone);
    expect(adapter().listSessions().map((s) => s.id)).toEqual(["keep"]);
    expect(cacheKeys()).toHaveLength(1);
  });

  test("search, time range, tool search and detail never drop entries", async () => {
    seed("keep", "e.jsonl", [msg("user", "keep", ISO_A)]);
    const gone = seed("gone", "e.jsonl", [msg("user", "gone", ISO_B)]);
    adapter().listSessions();
    rmSync(gone);

    const a = adapter();
    a.searchSessions!({ text: "keep" });
    a.listSessionsByTimeRange!({});
    a.toolSearchSessions!({ tool: "Read" });
    await a.getSessionDetail!("keep", {});
    expect(cacheKeys()).toHaveLength(2);
  });

  test("invalid timestamp fails every listing, is not cached, and nothing is dropped", () => {
    const good = seed("good", "e.jsonl", [msg("user", "good", ISO_A)]);
    adapter().listSessions();
    expect(cacheKeys()).toHaveLength(1);

    rmSync(good);
    seed("bad", "e.jsonl", [msg("user", "ok line", ISO_A), "", msg("user", "bad line", "not-a-date")]);
    const failure = /Pi timestamp invalid for bad at .*e\.jsonl:2/;
    expect(() => adapter().listSessions()).toThrow(failure);
    expect(() => adapter().listSessions()).toThrow(failure);
    expect(cacheKeys()).toHaveLength(1);
  });

  test("flushes every 200 new digests, without dropping entries before the walk ends", () => {
    const old = seed("old", "e.jsonl", [msg("user", "old", ISO_A)]);
    adapter().listSessions();
    rmSync(old);

    // One session dir, so files are read in name order and the marker comes last.
    for (let i = 0; i < 250; i += 1) {
      seed("big", `f${String(i).padStart(3, "0")}.jsonl`, [msg("user", `m${i}`, ISO_A)]);
    }
    seed("big", "zzz.jsonl", [JSON.stringify({ type: "custom", marker: "OAS71-MIDWAY" })]);

    // Look at the cache on disk while the run is still going (what a kill would leave).
    const parse = JSON.parse;
    let midway: number | undefined;
    JSON.parse = ((text: string, reviver?: Parameters<typeof parse>[1]) => {
      if (midway === undefined && text.includes("OAS71-MIDWAY")) midway = cacheKeys().length;
      return parse(text, reviver);
    }) as typeof JSON.parse;
    try {
      adapter().listSessions();
    } finally {
      JSON.parse = parse;
    }

    expect(midway).toBe(201); // the old entry + the first 200 new ones
    expect(cacheKeys()).toHaveLength(251); // end of run: all flushed, old entry dropped
  });
});
