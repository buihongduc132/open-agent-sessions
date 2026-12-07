/**
 * Plan Task 7 [U2][U4]. `oas stats` command.
 */

export interface StatsIo {
  out(s: string): void;
  err(s: string): void;
}

/** Output formats of `--format`. `rows` = raw SessionStats[] (used by remote pulls). */
export const STATS_FORMATS = ["json", "text", "rows"] as const;
export type StatsFormat = (typeof STATS_FORMATS)[number];

/**
 * Flags: --group-by --metric --where --min --format json|text|rows --local-only.
 * Returns exit code: 0 ok, 2 on StatsArgError (stderr one line naming the bad token).
 * Per-agent row counts go to stderr (G13); stdout is only the formatted result.
 */
export async function runStats(
  argv: Record<string, string | number | boolean>,
  io?: StatsIo,
): Promise<number> {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard runStats");
}
