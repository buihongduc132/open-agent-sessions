import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cellText, hostChip, quotaText } from "../src/dash/copy";
import type { QuotaStatus } from "../src/stats/types";

const SRC = join(import.meta.dir, "..", "src", "dash");
const GUARD =
  /simulated|TODO|mock|placeholder|coming soon|beta|debug|\bR[1-5]\b|read-only|localStorage|Tip:|How to use|oas\.config|\.yaml|\.yml|config file|env var/i;

describe("dev-copy guard (T10 a)", () => {
  test("src/dash/page.html exists", () => {
    expect(existsSync(join(SRC, "page.html"))).toBe(true);
  });

  test("page.html carries no dev wording", () => {
    const text = readFileSync(join(SRC, "page.html"), "utf8");
    expect(GUARD.test(text)).toBe(false);
  });

  test("copy.ts carries no dev wording", () => {
    const text = readFileSync(join(SRC, "copy.ts"), "utf8");
    expect(text).not.toContain("NOT_IMPLEMENTED");
    expect(GUARD.test(text)).toBe(false);
  });
});

describe("hostChip (T10 b)", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");
  test("live: `main2 · 12 min ago`", () => {
    const savedAt = new Date(now.getTime() - 12 * 60_000).toISOString();
    expect(hostChip({ name: "main2", state: "live", savedAt }, now)).toBe("main2 · 12 min ago");
  });
  test("stale: `main2 · offline · cached 3 h ago`", () => {
    const savedAt = new Date(now.getTime() - 3 * 3_600_000).toISOString();
    expect(hostChip({ name: "main2", state: "stale", savedAt }, now)).toBe("main2 · offline · cached 3 h ago");
  });
  test("offline without snapshot still names the host and says offline", () => {
    const chip = hostChip({ name: "main2", state: "offline", savedAt: null }, now);
    expect(chip).toContain("main2");
    expect(chip).toContain("offline");
  });
});

describe("cellText (T10 c, G2)", () => {
  test("null value: n/a with a per-metric hint", () => {
    expect(cellText({ value: null, partial: false }, "tokens")).toEqual({
      text: "n/a",
      hint: "This agent does not store tokens",
    });
  });
  test("null hint uses the lower-case metric label", () => {
    expect(cellText({ value: null, partial: false }, "tools").hint).toBe("This agent does not store tool calls");
  });
  test("partial: text ends with ~ and carries the partial hint", () => {
    const v = cellText({ value: 1500, partial: true }, "tokens");
    expect(v.text.endsWith("~")).toBe(true);
    expect(v.hint).toBe("Some sessions do not report this");
  });
  test("plain numbers: 1.2M for tokens, 45 min for duration", () => {
    expect(cellText({ value: 1_200_000, partial: false }, "tokens").text).toBe("1.2M");
    expect(cellText({ value: 45 * 60_000, partial: false }, "duration").text).toBe("45 min");
  });
  test("complete cell has no hint", () => {
    expect(cellText({ value: 7, partial: false }, "sessions").hint).toBeUndefined();
  });
});

describe("quotaText (T10 d)", () => {
  test("null status: No cap set", () => {
    expect(quotaText(null)).toBe("No cap set");
  });
  test("set cap: `1.2M / 5M tokens this week`", () => {
    const status: QuotaStatus = {
      cap: { metric: "tokens", per: "week", limit: 5_000_000 },
      used: 1_200_000,
      ratio: 0.24,
      windowStart: "2026-12-07T00:00:00.000Z",
    };
    expect(quotaText(status)).toBe("1.2M / 5M tokens this week");
  });
});
