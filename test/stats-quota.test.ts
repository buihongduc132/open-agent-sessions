import { describe, expect, test } from "bun:test";
import { evaluateQuota, validateQuotaCaps } from "../src/stats/quota";
import { NOT_IMPLEMENTED_PREFIX, STATS_ERR } from "../src/stats/types";
import type { QuotaCap, SessionStats } from "../src/stats/types";

function row(started: string, tokens: number | null, agent: SessionStats["agent"] = "claude"): SessionStats {
  return {
    id: `${agent}-${started}`,
    host: "main4",
    agent,
    alias: "main",
    project: "p",
    model: "m",
    started,
    ended: started,
    messages: 1,
    activeMs: null,
    tokens: tokens === null ? null : { total: tokens, in: null, out: null, cacheRead: null, cacheWrite: null },
    tools: null,
    mcp: null,
    skills: null,
  };
}

// Wed 2026-12-09; ISO week starts Monday 2026-12-07 (UTC)
const NOW = new Date("2026-12-09T12:00:00.000Z");
const WEEK_TOKENS: QuotaCap = { metric: "tokens", per: "week", limit: 1000 };

function codeOf(fn: () => unknown): { message: string; code?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(NOT_IMPLEMENTED_PREFIX)) throw e;
    return e as { message: string; code?: string };
  }
  throw new Error("expected throw");
}

describe("validateQuotaCaps (T6, G9)", () => {
  test("undefined gives []", () => {
    expect(validateQuotaCaps(undefined)).toEqual([]);
  });
  test("valid caps pass through", () => {
    const caps = [
      { agent: "claude", metric: "tokens", per: "week", limit: 5_000_000 },
      { model: "glm-5.3", metric: "sessions", per: "day", limit: 10 },
    ];
    expect(validateQuotaCaps(caps)).toEqual(caps as QuotaCap[]);
  });
  test("unknown metric names index and token", () => {
    const err = codeOf(() => validateQuotaCaps([{ metric: "fuel", per: "week", limit: 1 }]));
    expect(err.message).toContain('quota[0].metric "fuel" is not a known stat');
    expect(err.code).toBe(STATS_ERR.QUOTA_UNKNOWN_METRIC);
  });
  test("index in the message follows the bad entry", () => {
    const err = codeOf(() =>
      validateQuotaCaps([{ metric: "tokens", per: "day", limit: 1 }, { metric: "fuel", per: "day", limit: 1 }]),
    );
    expect(err.message).toContain("quota[1].metric");
  });
  test("limit must be > 0", () => {
    expect(codeOf(() => validateQuotaCaps([{ metric: "tokens", per: "week", limit: 0 }])).code).toBe(
      STATS_ERR.QUOTA_BAD_LIMIT,
    );
    expect(codeOf(() => validateQuotaCaps([{ metric: "tokens", per: "week", limit: -1 }])).code).toBe(
      STATS_ERR.QUOTA_BAD_LIMIT,
    );
  });
  test("per must be day, week or month", () => {
    expect(codeOf(() => validateQuotaCaps([{ metric: "tokens", per: "year", limit: 1 }])).code).toBe(
      STATS_ERR.QUOTA_BAD_PERIOD,
    );
  });
});

describe("evaluateQuota (T6)", () => {
  test("no caps gives []", () => {
    expect(evaluateQuota([row("2026-12-08T00:00:00.000Z", 5)], [], NOW)).toEqual([]);
  });

  test("week window counts this week only (600 now, 700 last month)", () => {
    const [s] = evaluateQuota(
      [row("2026-12-08T10:00:00.000Z", 600), row("2026-11-20T10:00:00.000Z", 700)],
      [WEEK_TOKENS],
      NOW,
    );
    expect(s.used).toBe(600);
    expect(s.ratio).toBeCloseTo(0.6, 10);
    expect(s.cap).toEqual(WEEK_TOKENS);
    expect(s.windowStart).toBe("2026-12-07T00:00:00.000Z");
  });

  test("day and month windows start at UTC day / month start", () => {
    const data = [row("2026-12-09T01:00:00.000Z", 1), row("2026-12-02T01:00:00.000Z", 10)];
    const [day, month] = evaluateQuota(
      data,
      [
        { metric: "tokens", per: "day", limit: 100 },
        { metric: "tokens", per: "month", limit: 100 },
      ],
      NOW,
    );
    expect(day.windowStart).toBe("2026-12-09T00:00:00.000Z");
    expect(day.used).toBe(1);
    expect(month.windowStart).toBe("2026-12-01T00:00:00.000Z");
    expect(month.used).toBe(11);
  });

  test("agent cap ignores other agents", () => {
    const [s] = evaluateQuota(
      [row("2026-12-08T00:00:00.000Z", 100, "claude"), row("2026-12-08T00:00:00.000Z", 900, "pi")],
      [{ agent: "claude", metric: "tokens", per: "week", limit: 1000 }],
      NOW,
    );
    expect(s.used).toBe(100);
  });

  test("model cap ignores other models", () => {
    const a = row("2026-12-08T00:00:00.000Z", 100);
    const b = { ...row("2026-12-08T00:00:00.000Z", 300), model: "other" };
    const [s] = evaluateQuota([a, b], [{ model: "m", metric: "tokens", per: "week", limit: 1000 }], NOW);
    expect(s.used).toBe(100);
  });

  test("all-null tokens give used null and ratio null", () => {
    const [s] = evaluateQuota([row("2026-12-08T00:00:00.000Z", null)], [WEEK_TOKENS], NOW);
    expect(s.used).toBeNull();
    expect(s.ratio).toBeNull();
  });

  test("one status per cap, in cap order", () => {
    const caps: QuotaCap[] = [WEEK_TOKENS, { metric: "sessions", per: "week", limit: 5 }];
    const res = evaluateQuota([row("2026-12-08T00:00:00.000Z", 1)], caps, NOW);
    expect(res.map((r) => r.cap.metric)).toEqual(["tokens", "sessions"]);
    expect(res[1].used).toBe(1);
  });
});
