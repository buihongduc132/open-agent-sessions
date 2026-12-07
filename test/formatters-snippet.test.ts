import { describe, expect, test } from "bun:test";
import { formatSessionsJson } from "../src/cli/formatters/json";
import { formatSessionRow, formatSessionRowSimple } from "../src/cli/formatters/text";
import { ageText } from "../src/core/index-sync";
import type { SessionSummary } from "../src/core/types";

// oas-index-sync RED T2/T4 formatter cases [U2] [G3].
function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "s-001",
    agent: "pi",
    alias: "pi",
    title: "Short title",
    created_at: "2026-03-03T13:16:46Z",
    updated_at: "2026-03-03T13:49:20Z",
    message_count: 5,
    storage: "jsonl",
    ...overrides,
  } as SessionSummary;
}

const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

describe("formatSessionsJson snippet / synced_at [R5-F1]", () => {
  test("emits snippet and synced_at when set; omits both when unset (byte-identical to v1 keys)", () => {
    const set = JSON.parse(formatSessionsJson([session({ snippet: "hello snippet", synced_at: "2026-03-04T00:00:00Z" })]));
    expect(set[0].snippet).toBe("hello snippet");
    expect(set[0].synced_at).toBe("2026-03-04T00:00:00Z");
    const unset = JSON.parse(formatSessionsJson([session()]));
    expect("snippet" in unset[0]).toBe(false);
    expect("synced_at" in unset[0]).toBe(false);
    expect(Object.keys(unset[0]).sort()).toEqual(["agent", "alias", "created_at", "id", "message_count", "title", "updated_at"]);
  });

  test('keeps snippet "" when set to the empty string', () => {
    const rows = JSON.parse(formatSessionsJson([session({ snippet: "" })]));
    expect("snippet" in rows[0]).toBe(true);
    expect(rows[0].snippet).toBe("");
  });
});

describe("text row synced suffix [R6-F1] [G3]", () => {
  test('formatSessionRow with synced_at 3h old ends "(synced 3h ago)"', () => {
    const row = formatSessionRow(session({ synced_at: hoursAgo(3) }));
    expect(row.endsWith("(synced 3h ago)")).toBe(true);
  });

  test("formatSessionRowSimple with synced_at ends with the same suffix", () => {
    const row = formatSessionRowSimple(session({ synced_at: hoursAgo(3) }));
    expect(row.endsWith("(synced 3h ago)")).toBe(true);
  });

  test('150-char title, non-full: row ends "(synced 3h ago)" and the title part is truncated with "..."', () => {
    const long = "T".repeat(150);
    const row = formatSessionRow(session({ title: long, synced_at: hoursAgo(3) }));
    expect(row.endsWith("(synced 3h ago)")).toBe(true);
    expect(row).toContain("...");
    expect(row).not.toContain(long);
  });

  test("formatSessionRowSimple with a 150-char title still ends with the suffix", () => {
    const row = formatSessionRowSimple(session({ title: "T".repeat(150), synced_at: hoursAgo(3) }));
    expect(row.endsWith("(synced 3h ago)")).toBe(true);
  });

  test("both formatters are byte-identical to v1 when synced_at is unset", () => {
    const s = session();
    // v1 shapes: no suffix at all, set case differs only by the suffix
    expect(formatSessionRow(s)).not.toContain("synced");
    expect(formatSessionRowSimple(s)).not.toContain("synced");
    const withSync = formatSessionRow({ ...s, synced_at: hoursAgo(2) });
    expect(withSync).toBe(`${formatSessionRow(s)} (synced 2h ago)`);
    const simpleSync = formatSessionRowSimple({ ...s, synced_at: hoursAgo(2) });
    expect(simpleSync).toBe(`${formatSessionRowSimple(s)} (synced 2h ago)`);
  });

  test("host tag and stale mark stay in front of the suffix", () => {
    const row = formatSessionRow(session({ host: "main2", synced_at: hoursAgo(30) }));
    expect(row.startsWith("[main2] ")).toBe(true);
    expect(row.endsWith("(synced 1d ago)")).toBe(true);
  });
});

describe("ageText [C11]", () => {
  const now = Date.parse("2026-03-10T12:00:00Z");
  test("<1h in minutes, <24h in hours, else days; floored", () => {
    expect(ageText("2026-03-10T11:55:00Z", now)).toBe("5m");
    expect(ageText("2026-03-10T11:00:30Z", now)).toBe("59m");
    expect(ageText("2026-03-10T09:00:00Z", now)).toBe("3h");
    expect(ageText("2026-03-09T13:00:00Z", now)).toBe("23h");
    expect(ageText("2026-03-08T12:00:00Z", now)).toBe("2d");
    expect(ageText("2026-03-05T06:00:00Z", now)).toBe("5d");
  });
  test("future ts gives 0m, never negative", () => {
    expect(ageText("2026-03-10T13:00:00Z", now)).toBe("0m");
  });
});
