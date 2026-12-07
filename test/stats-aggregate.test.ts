import { describe, expect, test } from "bun:test";
import {
  StatsArgError,
  aggregateStats,
  parseStatsArgs,
  sessionAxisValue,
  sessionMetricValue,
} from "../src/stats/aggregate";
import { NOT_IMPLEMENTED_PREFIX, STATS_ERR } from "../src/stats/types";
import type { Metric, SessionStats, StatsQuery } from "../src/stats/types";

function row(p: Partial<SessionStats> & { tok?: number | null }): SessionStats {
  const { tok, ...rest } = p;
  return {
    id: "s",
    host: "main4",
    agent: "claude",
    alias: "main",
    project: "proj",
    model: "m1",
    started: "2026-12-01T00:00:00.000Z",
    ended: "2026-12-01T01:00:00.000Z",
    messages: 2,
    activeMs: 60_000,
    tokens:
      tok === undefined
        ? null
        : tok === null
          ? null
          : { total: tok, in: null, out: null, cacheRead: null, cacheWrite: null },
    tools: null,
    mcp: null,
    skills: null,
    ...rest,
  };
}

function q(over: Partial<StatsQuery> = {}): StatsQuery {
  return { groupBy: ["agent"], metrics: ["tokens"], where: {}, min: {}, ...over };
}

describe("aggregateStats (T3, G2)", () => {
  const rows = [
    row({ agent: "claude", tok: 100 }),
    row({ agent: "claude", tok: null }),
    row({ agent: "pi", tok: 50 }),
  ];

  test("group with some null and some numeric tokens is partial, never complete", () => {
    const res = aggregateStats(rows, q());
    const claude = res.groups.find((g) => g.key.agent === "claude")!;
    const pi = res.groups.find((g) => g.key.agent === "pi")!;
    expect(claude.cells.tokens).toEqual({ value: 100, partial: true });
    expect(pi.cells.tokens).toEqual({ value: 50, partial: false });
    expect(res.sessionCount).toBe(3);
  });

  test("all-null group has value null and partial false", () => {
    const res = aggregateStats([row({ agent: "zcode", tok: null }), row({ agent: "zcode", tok: null })], q());
    expect(res.groups[0].cells.tokens).toEqual({ value: null, partial: false });
  });

  test("where drops non-matching groups and rows", () => {
    const res = aggregateStats(rows, q({ where: { agent: ["claude"] } }));
    expect(res.groups.map((g) => g.key.agent)).toEqual(["claude"]);
    expect(res.sessionCount).toBe(2);
  });

  test("where with several values keeps each listed value", () => {
    const mixed = [...rows, row({ agent: "codex", tok: 1 })];
    const res = aggregateStats(mixed, q({ where: { agent: ["claude", "codex"] } }));
    expect(res.groups.map((g) => g.key.agent).sort()).toEqual(["claude", "codex"]);
  });

  test("min keeps groups with value >= N and drops null values", () => {
    const res = aggregateStats(rows, q({ min: { tokens: 60 } }));
    expect(res.groups.map((g) => g.key.agent)).toEqual(["claude"]);
    const none = aggregateStats([row({ agent: "zcode", tok: null })], q({ min: { tokens: 0 } }));
    expect(none.groups).toEqual([]);
  });

  test("two-axis grouping yields cross groups", () => {
    const data = [
      row({ agent: "claude", model: "a", tok: 1 }),
      row({ agent: "claude", model: "b", tok: 2 }),
      row({ agent: "pi", model: "a", tok: 4 }),
    ];
    const res = aggregateStats(data, q({ groupBy: ["agent", "model"] }));
    expect(res.groups.length).toBe(3);
    expect(res.groups.map((g) => `${g.key.agent}/${g.key.model}`).sort()).toEqual([
      "claude/a",
      "claude/b",
      "pi/a",
    ]);
  });

  test("null axis value groups under n/a", () => {
    const res = aggregateStats([row({ project: null, tok: 1 })], q({ groupBy: ["project"] }));
    expect(res.groups[0].key.project).toBe("n/a");
  });

  test("groups sort by first metric desc, null values last", () => {
    const data = [
      row({ agent: "zcode", tok: null }),
      row({ agent: "pi", tok: 5 }),
      row({ agent: "claude", tok: 50 }),
    ];
    const res = aggregateStats(data, q());
    expect(res.groups.map((g) => g.key.agent)).toEqual(["claude", "pi", "zcode"]);
  });

  test("empty rows give no groups and sessionCount 0", () => {
    const res = aggregateStats([], q());
    expect(res.groups).toEqual([]);
    expect(res.sessionCount).toBe(0);
  });

  test("all metrics follow the plan rules in one pass", () => {
    const data = [
      row({
        messages: 3,
        activeMs: 1000,
        tokens: { total: null, in: 10, out: 5, cacheRead: null, cacheWrite: null },
        tools: { Bash: 2, Read: 1 },
        mcp: { slack: 4 },
        skills: { deploy: 1 },
      }),
      row({
        messages: 4,
        activeMs: 2000,
        tokens: { total: 20, in: 1, out: 1, cacheRead: null, cacheWrite: null },
        tools: { Bash: 1 },
        mcp: { slack: 1 },
        skills: { deploy: 2 },
      }),
    ];
    const metrics: Metric[] = ["sessions", "messages", "tokens", "duration", "tools", "mcp", "skills"];
    const cells = aggregateStats(data, q({ metrics })).groups[0].cells;
    expect(cells.sessions).toEqual({ value: 2, partial: false });
    expect(cells.messages).toEqual({ value: 7, partial: false });
    expect(cells.tokens).toEqual({ value: 35, partial: false });
    expect(cells.duration).toEqual({ value: 3000, partial: false });
    expect(cells.tools).toEqual({ value: 4, partial: false });
    expect(cells.mcp).toEqual({ value: 5, partial: false });
    expect(cells.skills).toEqual({ value: 3, partial: false });
  });

  test("session with 0 messages or missing timestamps has null duration, not 0 or NaN", () => {
    const res = aggregateStats(
      [row({ messages: 0, activeMs: null, started: null, ended: null })],
      q({ metrics: ["duration"] }),
    );
    const cell = res.groups[0].cells.duration;
    expect(cell.value).toBeNull();
    expect(Number.isNaN(cell.value)).toBe(false);
  });

  test("totals cover all filtered rows with the same cell rules", () => {
    const res = aggregateStats(rows, q({ metrics: ["sessions", "tokens"] }));
    expect(res.totals.sessions).toEqual({ value: 3, partial: false });
    expect(res.totals.tokens).toEqual({ value: 150, partial: true });
  });

  test("result echoes the query", () => {
    const query = q({ metrics: ["sessions"] });
    expect(aggregateStats(rows, query).query).toEqual(query);
  });
});

describe("sessionMetricValue / sessionAxisValue (T3 seam)", () => {
  test("tokens prefer total, fall back to in+out, else null", () => {
    expect(sessionMetricValue(row({ tok: 9 }), "tokens")).toBe(9);
    expect(
      sessionMetricValue(
        row({ tokens: { total: null, in: 3, out: 4, cacheRead: null, cacheWrite: null } }),
        "tokens",
      ),
    ).toBe(7);
    expect(sessionMetricValue(row({ tok: null }), "tokens")).toBeNull();
  });
  test("sessions metric is always 1", () => {
    expect(sessionMetricValue(row({}), "sessions")).toBe(1);
  });
  test("axis values read the row fields; null stays null", () => {
    expect(sessionAxisValue(row({ agent: "pi" }), "agent")).toBe("pi");
    expect(sessionAxisValue(row({ host: "main2" }), "host")).toBe("main2");
    expect(sessionAxisValue(row({ project: null }), "project")).toBeNull();
    expect(sessionAxisValue(row({ model: "x" }), "model")).toBe("x");
  });
});

function catchArg(fn: () => unknown): StatsArgError {
  try {
    fn();
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(NOT_IMPLEMENTED_PREFIX)) throw e;
    return e as StatsArgError;
  }
  throw new Error("expected parseStatsArgs to throw");
}

describe("parseStatsArgs (T3, C2, C12)", () => {
  test("defaults: group agent, metrics sessions,tokens, no filters", () => {
    expect(parseStatsArgs({})).toEqual({
      groupBy: ["agent"],
      metrics: ["sessions", "tokens"],
      where: {},
      min: {},
    });
  });

  test("parses csv group-by, metric, where, min", () => {
    const parsed = parseStatsArgs({
      "group-by": "agent,model",
      metric: "tokens,duration",
      where: "agent=claude,pi;host=main2",
      min: "tokens=1000;sessions=2",
    });
    expect(parsed.groupBy).toEqual(["agent", "model"]);
    expect(parsed.metrics).toEqual(["tokens", "duration"]);
    expect(parsed.where).toEqual({ agent: ["claude", "pi"], host: ["main2"] });
    expect(parsed.min).toEqual({ tokens: 1000, sessions: 2 });
  });

  test("3 axes is rejected; message is one line naming the token", () => {
    const err = catchArg(() => parseStatsArgs({ "group-by": "agent,model,host" }));
    expect(err).toBeInstanceOf(StatsArgError);
    expect(err.code).toBe(STATS_ERR.TOO_MANY_AXES);
    expect(err.message).toContain("agent,model,host");
    expect(err.message).not.toContain("\n");
  });

  test("a,b,c is rejected naming a,b,c", () => {
    const err = catchArg(() => parseStatsArgs({ "group-by": "a,b,c" }));
    expect(err).toBeInstanceOf(StatsArgError);
    expect(err.message).toContain("a,b,c");
  });

  test("unknown axis names the bad token", () => {
    const err = catchArg(() => parseStatsArgs({ "group-by": "bogus" }));
    expect(err.code).toBe(STATS_ERR.UNKNOWN_AXIS);
    expect(err.token).toBe("bogus");
    expect(err.message).toContain("bogus");
  });

  test("unknown metric names the bad token", () => {
    const err = catchArg(() => parseStatsArgs({ metric: "nope" }));
    expect(err.code).toBe(STATS_ERR.UNKNOWN_METRIC);
    expect(err.message).toContain("nope");
  });

  test("non-numeric min is rejected", () => {
    const err = catchArg(() => parseStatsArgs({ min: "tokens=abc" }));
    expect(err.code).toBe(STATS_ERR.BAD_MIN);
    expect(err.message).toContain("abc");
  });

  test("negative min is rejected", () => {
    expect(catchArg(() => parseStatsArgs({ min: "tokens=-5" })).code).toBe(STATS_ERR.BAD_MIN);
  });

  test("where without = is malformed", () => {
    const err = catchArg(() => parseStatsArgs({ where: "agent" }));
    expect(err.code).toBe(STATS_ERR.BAD_WHERE);
    expect(err.message).toContain("agent");
  });
});
