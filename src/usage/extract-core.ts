/**
 * Shared extractor core for `oas usage` (plan R2, R5, R5b): context, source accounting, event skeleton.
 * Request-level events are window-filtered here (dropped amounts -> outOfWindow / undated);
 * session-level events are shipped unfiltered. Extractors never throw: failures set `source.failed`.
 */
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { asNumber } from "../stats/extract/common";
import { eventTokens } from "./dedupe";
import type { Amount, SourceTotal, UsageEvent } from "./types";
import { inWindow } from "./window";

export interface ExtractCtx {
  host: string;
  agent: string;
  alias: string;
  window: { since: string; until: string };
}

export interface ExtractResult {
  events: UsageEvent[];
  source: SourceTotal;
  requestSessions: string[];
}

export const zero = (): Amount => ({ events: 0, tokens: 0, measuredUsd: 0 });

export function add(a: Amount, ev: UsageEvent): void {
  a.events += 1;
  a.tokens += eventTokens(ev);
  a.measuredUsd += ev.measuredUsd ?? 0;
}

/** Accumulates events + source buckets for one store. */
export class Acc {
  readonly events: UsageEvent[] = [];
  readonly requestSessions = new Set<string>();
  readonly source: SourceTotal;
  constructor(private readonly ctx: ExtractCtx) {
    this.source = {
      host: ctx.host,
      source: `${ctx.agent}:${ctx.alias}`,
      raw: zero(),
      superseded: zero(),
      outOfWindow: zero(),
      undated: zero(),
      shipped: zero(),
      failed: null,
    };
  }

  /** A record replaced by a later one of the same id (counted raw + superseded, never shipped). */
  superseded(ev: UsageEvent): void {
    add(this.source.raw, ev);
    add(this.source.superseded, ev);
  }

  push(ev: UsageEvent): void {
    add(this.source.raw, ev);
    if (ev.granularity === "request") {
      this.requestSessions.add(`${ev.agent}|${ev.sessionId}`);
      if (ev.ts === null) return add(this.source.undated, ev);
      if (!inWindow(ev.ts, this.ctx.window)) return add(this.source.outOfWindow, ev);
    }
    add(this.source.shipped, ev);
    this.events.push(ev);
  }

  fail(message: string): void {
    const first = message.split("\n")[0];
    this.source.failed = this.source.failed ? `${this.source.failed}; ${first}` : first;
    process.stderr.write(`oas usage: ${this.source.source}: ${first}\n`);
  }

  result(): ExtractResult {
    return { events: this.events, source: this.source, requestSessions: [...this.requestSessions] };
  }
}

export function base(ctx: ExtractCtx, sessionId: string): Omit<UsageEvent, "requestId" | "granularity" | "ts"> {
  return {
    host: ctx.host,
    agent: ctx.agent,
    alias: ctx.alias,
    sessionId,
    provider: null,
    model: null,
    project: null,
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    cacheWrite1h: null,
    reasoning: null,
    totalOnly: null,
    measuredUsd: null,
  };
}

export const n = (v: unknown): number => asNumber(v) ?? 0;
export const nonNeg = (v: number): number => (v > 0 ? v : 0);
export const measured = (v: unknown): number | null => {
  const x = asNumber(v);
  return x !== undefined && x > 0 ? x : null;
};

/** Files whose mtime is before `since` cannot hold in-window records: skipped (not read, not counted). */
export function touchedSince(path: string, since: string): boolean {
  try {
    return statSync(path).mtimeMs >= Date.parse(since);
  } catch {
    return true; // let the reader report the error
  }
}

/** Open `dbPath` read-only, run `fn`, always close; open failure -> failed source. */
export function withDb(dbPath: string, ctx: ExtractCtx, fn: (db: Database, ctx: ExtractCtx, label: string) => ExtractResult): ExtractResult {
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (error) {
    const acc = new Acc(ctx);
    acc.fail(`${dbPath}: ${(error as Error).message}`);
    return acc.result();
  }
  try {
    return fn(db, ctx, dbPath);
  } finally {
    db.close();
  }
}

