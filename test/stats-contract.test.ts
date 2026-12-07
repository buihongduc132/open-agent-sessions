import { describe, expect, test } from "bun:test";
import { createClaudeAdapter } from "../src/adapters/claude";
import type {
  AdapterSessionStats,
  Axis,
  Cell,
  CollectResult,
  HostState,
  Metric,
  QuotaCap,
  QuotaStatus,
  SessionStats,
  StatsGroup,
  StatsQuery,
  StatsResult,
  TokenCounts,
} from "../src/stats/types";
import { STATS_AXES, STATS_ERR, STATS_METRICS } from "../src/stats/types";
import type { StatsApiResponse, HostView, QuotaView, HealthzResponse } from "../src/dash/types";
import type { Config } from "../src/config/types";
import type { Adapter } from "../src/core/types";

describe("stats contract (scaffold)", () => {
  test("every contract name compiles and runtime lists match the unions", () => {
    const axes: Axis[] = [...STATS_AXES];
    const metrics: Metric[] = [...STATS_METRICS];
    expect(axes).toEqual(["project", "agent", "model", "host"]);
    expect(metrics).toEqual(["sessions", "messages", "tokens", "duration", "tools", "mcp", "skills"]);
    expect(STATS_ERR.TOO_MANY_AXES).toBe("STATS_TOO_MANY_AXES");
    // type-only usage keeps the names exported
    const unused: [
      TokenCounts?, SessionStats?, AdapterSessionStats?, StatsQuery?, Cell?, StatsGroup?, StatsResult?,
      QuotaCap?, QuotaStatus?, HostState?, CollectResult?, StatsApiResponse?, HostView?, QuotaView?,
      HealthzResponse?, Config?, Adapter?,
    ] = [];
    expect(unused.length).toBe(0);
  });

  test("claude adapter has no getSessionStats until GREEN wires it", () => {
    const adapter = createClaudeAdapter({ agent: "claude", alias: "t", enabled: true, path: "/nonexistent" } as never);
    expect(adapter.getSessionStats).toBeUndefined();
  });
});
