/**
 * Plan Task 7 [U2][U4]. `oas stats` command.
 */
import { aggregateStats, parseStatsArgs, StatsArgError } from "../stats/aggregate";
import { resolveHostName, collectLocalStats } from "../stats/collect";
import { collectAllStats } from "../stats/hosts";
import { loadStatsRuntime, type StatsRuntime } from "../stats/runtime";
import { STATS_EXIT_ARG, STATS_EXIT_FAILURE, STATS_EXIT_OK } from "../stats/types";
import type { Axis, Metric, StatsResult } from "../stats/types";

export interface StatsIo {
  out(s: string): void;
  err(s: string): void;
}

/** Output formats of `--format`. `rows` = raw SessionStats[] (used by remote pulls). */
export const STATS_FORMATS = ["json", "text", "rows"] as const;
export type StatsFormat = (typeof STATS_FORMATS)[number];

const defaultIo: StatsIo = {
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
};

function cellString(value: number | null, partial: boolean): string {
  if (value === null) return "n/a";
  return `${Number.isInteger(value) ? value : value.toFixed(1)}${partial ? "~" : ""}`;
}

export function formatStatsText(result: StatsResult): string {
  const axes = result.query.groupBy as Axis[];
  const metrics = result.query.metrics as Metric[];
  const header = [...axes, ...metrics];
  const table: string[][] = [header];
  for (const g of result.groups) {
    table.push([
      ...axes.map((a) => g.key[a] ?? "n/a"),
      ...metrics.map((m) => cellString(g.cells[m].value, g.cells[m].partial)),
    ]);
  }
  table.push([
    ...axes.map((_, i) => (i === 0 ? "total" : "")),
    ...metrics.map((m) => cellString(result.totals[m].value, result.totals[m].partial)),
  ]);
  const widths = header.map((_, c) => Math.max(...table.map((r) => r[c].length)));
  return table.map((r) => r.map((cell, c) => cell.padEnd(widths[c])).join("  ").trimEnd()).join("\n") + "\n";
}

/**
 * Flags: --group-by --metric --where --min --format json|text|rows --local-only.
 * Returns exit code: 0 ok, 2 on StatsArgError (stderr one line naming the bad token).
 * Per-agent row counts go to stderr (G13); stdout is only the formatted result.
 */
export async function runStats(
  argv: Record<string, string | number | boolean>,
  io: StatsIo = defaultIo,
  runtime?: StatsRuntime,
): Promise<number> {
  const format = String(argv.format ?? "json");
  if (!(STATS_FORMATS as readonly string[]).includes(format)) {
    io.err(`oas stats: unknown format: "${format}" (use json, text or rows)\n`);
    return STATS_EXIT_ARG;
  }
  let query;
  try {
    query = parseStatsArgs(argv);
  } catch (error) {
    if (error instanceof StatsArgError) {
      io.err(`oas stats: ${error.message}\n`);
      return STATS_EXIT_ARG;
    }
    throw error;
  }

  try {
    const { config, registry } = runtime ?? loadStatsRuntime();
    const collected = argv["local-only"]
      ? (() => {
          const host = resolveHostName(config);
          const local = collectLocalStats(registry, host);
          return { rows: local.rows, coverage: { [host]: local.coverage } };
        })()
      : await collectAllStats(config, registry, {});
    for (const [host, cov] of Object.entries(collected.coverage)) {
      const parts = Object.entries(cov).map(([key, n]) => `${key}=${n}`);
      io.err(`oas stats: ${host}: ${parts.join(" ") || "no agents"}\n`);
    }
    if (format === "rows") {
      io.out(JSON.stringify(collected.rows));
      return STATS_EXIT_OK;
    }
    const result = aggregateStats(collected.rows, query);
    io.out(format === "text" ? formatStatsText(result) : JSON.stringify(result));
    return STATS_EXIT_OK;
  } catch (error) {
    io.err(`oas stats: ${(error as Error).message}\n`);
    return STATS_EXIT_FAILURE;
  }
}
