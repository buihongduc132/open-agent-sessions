/**
 * Quota snapshot reader (plan R9): the quota-dashboard collector's `data/snapshot.json`, never a live API.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { QuotaSnapshot, QuotaWindow } from "./types";

export const DEFAULT_QUOTA_SNAPSHOT = join("Documents", "Projects", "bhd", "agent-quota-dashboard", "data", "snapshot.json");

export function defaultQuotaPath(home: string = process.env.HOME || homedir()): string {
  return join(home, DEFAULT_QUOTA_SNAPSHOT);
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One window per (src, group, ref, w) of `pools[]`; paired fields ignored. Missing/bad file -> null + one stderr line. */
export function readQuotaSnapshot(path: string, host: string): QuotaSnapshot | null {
  let raw: Record<string, unknown>;
  try {
    if (!existsSync(path)) {
      process.stderr.write(`oas usage: quota snapshot not found: ${path}\n`);
      return null;
    }
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    raw = parsed as Record<string, unknown>;
  } catch (error) {
    process.stderr.write(`oas usage: quota snapshot unreadable: ${path} (${(error as Error).message.split("\n")[0]})\n`);
    return null;
  }
  const windows: QuotaWindow[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.pools) ? raw.pools : []) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const window = str(p.w);
    if (!window) continue;
    const key = JSON.stringify([p.src ?? null, p.group ?? null, p.ref ?? null, window]);
    if (seen.has(key)) continue;
    seen.add(key);
    windows.push({
      host,
      provider: str(p.name) ?? "unknown",
      source: str(p.src) ?? "unknown",
      group: str(p.group),
      account: str(p.ref),
      window,
      leftPct: num(p.left),
      resetAt: str(p.reset),
      observedAt: str(p.observedAt),
      stale: p.stale === true,
    });
  }
  const unavailable: Record<string, number> = {};
  if (raw.unavailable && typeof raw.unavailable === "object") {
    for (const [k, v] of Object.entries(raw.unavailable as Record<string, unknown>)) if (typeof v === "number") unavailable[k] = v;
  }
  return { host, path, capturedAt: str(raw.at), windows, unavailable };
}
