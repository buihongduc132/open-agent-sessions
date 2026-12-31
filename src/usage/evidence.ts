import { createHash } from "node:crypto";
import type { UsageEvent } from "./types";

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

export function contentEvidence(content: unknown): string | undefined {
  return content && (!Array.isArray(content) || content.length) ? digest(content) : undefined;
}

// Apply last, after an adapter's arithmetic. A missing breakdown may still have an explicit total.
export function tokenFallback(total: unknown, ...counts: unknown[]): Partial<UsageEvent> | undefined {
  // Counts must be disjoint. A larger total cannot be priced from the known kinds alone.
  const amount = typeof total === "number" && Number.isFinite(total) ? total : null;
  let sum: number | null = null;
  for (const value of counts) {
    if (typeof value === "number" && Number.isFinite(value)) sum = (sum ?? 0) + value;
  }
  if (sum !== null && (amount === null || amount <= sum)) return;
  return { input: null, output: null, cacheRead: null, cacheWrite: null, cacheWrite1h: null, reasoning: null, totalOnly: amount };
}

// A synthetic id is only unique within a session. Bind it to the complete ordered sequence
// before window filtering. Never transmit content or use equal amounts alone as evidence.
export function markCopies(events: UsageEvent[], context?: string): void {
  if (!events.some(e => e.synthetic)) return;
  const hash = createHash("sha256");
  let evidence = !!context;
  let first: string | undefined;
  if (context) hash.update(context);
  for (const e of events) {
    if (e.ts) {
      first ??= e.ts;
      if (e.ts !== first || e.copyId) evidence = true;
    }
    hash.update(JSON.stringify([e.synthetic ? null : e.requestId, e.copyId, e.ts, e.provider, e.model,
      e.input, e.output, e.cacheRead, e.cacheWrite, e.cacheWrite1h, e.reasoning, e.totalOnly, e.measuredUsd]));
  }
  const session = evidence && first ? hash.digest("hex").slice(0, 32) : undefined;
  for (const [i, e] of events.entries()) {
    if (e.synthetic) e.copyId = session ? session + "." + i : undefined;
  }
}
