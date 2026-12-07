import { describe, expect, test } from "bun:test";
import { formatSessionsJson } from "../src/cli/formatters/json";
import { formatSessionRow, formatSessionRowSimple } from "../src/cli/formatters/text";
import type { SessionSummary } from "../src/core/types";

const base: SessionSummary = {
  id: "s1",
  agent: "pi",
  alias: "pi",
  title: "Hello world",
  created_at: "2026-03-01T00:00:00Z",
  updated_at: "2026-03-02T00:00:00Z",
  message_count: 3,
  storage: "jsonl",
};

describe("json formatter host/stale (oas-multi-machine T3)", () => {
  test("emits host and stale only when set", () => {
    const out = JSON.parse(formatSessionsJson([{ ...base, host: "main2", stale: true }, base]));
    expect(out[0].host).toBe("main2");
    expect(out[0].stale).toBe(true);
    expect("host" in out[1]).toBe(false);
    expect("stale" in out[1]).toBe(false);
  });

  test("host without stale => no stale key; output stays a plain array", () => {
    const out = JSON.parse(formatSessionsJson([{ ...base, host: "main4" }]));
    expect(Array.isArray(out)).toBe(true);
    expect(out[0].host).toBe("main4");
    expect("stale" in out[0]).toBe(false);
  });

  test("legacy rows are byte-identical (C13): no host/stale keys", () => {
    expect(Object.keys(JSON.parse(formatSessionsJson([base]))[0])).toEqual([
      "id", "title", "agent", "alias", "message_count", "created_at", "updated_at",
    ]);
    expect(Object.keys(JSON.parse(formatSessionsJson([{ ...base, host: "m" }]))[0])).toContain("host");
  });
});

describe("text formatter host tag and (stale) suffix [Review Focus 4]", () => {
  test("no host => row unchanged", () => {
    expect(formatSessionRow(base)).toBe("[pi:pi] [main] Hello world (s1)");
    expect(formatSessionRow({ ...base, host: "m" }).startsWith("[m] ")).toBe(true);
  });

  test("host set => `[host] ` prefix", () => {
    expect(formatSessionRow({ ...base, host: "main2" }, { full: true })).toBe("[main2] [pi:pi] [main] Hello world (s1)");
  });

  test("stale => ` (stale)` suffix, no ANSI", () => {
    const row = formatSessionRow({ ...base, host: "main2", stale: true }, { full: true });
    expect(row).toBe("[main2] [pi:pi] [main] Hello world (s1) (stale)");
    expect(row).not.toContain("\u001b");
  });

  test("formatSessionRowSimple (search) carries the same tag and suffix", () => {
    const s = { ...base, host: "main2", stale: true } as unknown as Parameters<typeof formatSessionRowSimple>[0];
    expect(formatSessionRowSimple(s)).toBe("[main2] [pi:pi] Hello world (s1) (stale)");
    expect(formatSessionRowSimple(base)).toBe("[pi:pi] Hello world (s1)");
  });

  test("title with newline/quotes/emoji stays single-line in text [Review Focus 3]", () => {
    const row = formatSessionRow({ ...base, host: "main2", title: 'a\nsay "hi" 😀' }, { full: true });
    expect(row.startsWith("[main2] ")).toBe(true);
    expect(row).not.toContain("\n");
    expect(row).toContain('say "hi" 😀');
  });
});
