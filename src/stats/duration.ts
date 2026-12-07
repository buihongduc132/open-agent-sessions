/**
 * Plan Task 2 [U2]. Active time: sorted gaps, each capped (G3).
 */

export const DEFAULT_GAP_CAP_MS = 1_800_000;

/** `null` when fewer than 2 valid timestamps; invalid strings ignored. */
export function activeDurationMs(timestamps: string[], capMs: number = DEFAULT_GAP_CAP_MS): number | null {
  const times: number[] = [];
  for (const ts of timestamps) {
    const ms = Date.parse(ts);
    if (Number.isFinite(ms)) times.push(ms);
  }
  if (times.length < 2) return null;
  times.sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < times.length; i++) {
    total += Math.min(times[i] - times[i - 1], capMs);
  }
  return total;
}
