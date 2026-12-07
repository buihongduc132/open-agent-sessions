/**
 * Plan Task 2 [U2]. Active time: sorted gaps, each capped (G3).
 */

export const DEFAULT_GAP_CAP_MS = 1_800_000;

/** `null` when fewer than 2 valid timestamps; invalid strings ignored. */
export function activeDurationMs(timestamps: string[], capMs: number = DEFAULT_GAP_CAP_MS): number | null {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard activeDurationMs");
}
