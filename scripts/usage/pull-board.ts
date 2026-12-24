#!/usr/bin/env bun
/**
 * Save the slack-board snapshot `oas usage` reads for ticket/topic attribution (plan R6b).
 * Keeps ONLY thread ids, ticket numbers and `topic:*` tag names (no titles, no text). Atomic write, mode 0600.
 * Usage: bun scripts/usage/pull-board.ts [board-url] [out-file]
 *   board-url default $OAS_BOARD_URL or https://bhd-main4.raven-tuatara.ts.net:18795
 *   out-file  default ~/.cache/oas/board-snapshot.json
 */
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { BoardSnapshot } from "../../src/usage/types";

const base = (process.argv[2] || process.env.OAS_BOARD_URL || "https://bhd-main4.raven-tuatara.ts.net:18795").replace(/\/+$/, "");
const url = base.endsWith("/api/snapshot") ? base : `${base}/api/snapshot`;
const out = process.argv[3] || join(process.env.HOME || homedir(), ".cache", "oas", "board-snapshot.json");

const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`board ${url}: HTTP ${res.status}`);
const board = (await res.json()) as {
  slack_threads?: { id: string; ticket_no?: string | null }[];
  app_tags?: { id: string; name: string }[];
  app_card_tags?: { thread_id: string; tag_id: string }[];
};
if (!Array.isArray(board.slack_threads)) throw new Error(`board ${url}: no slack_threads`);
const topicNames = new Map((board.app_tags ?? []).filter((t) => t.name.startsWith("topic:") && !t.name.includes("@")).map((t) => [t.id, t.name]));
const threads: BoardSnapshot["threads"] = {};
for (const t of board.slack_threads) threads[t.id] = { ticket: t.ticket_no || null, topics: [] };
for (const link of board.app_card_tags ?? []) {
  const name = topicNames.get(link.tag_id);
  const entry = threads[link.thread_id];
  if (name && entry && !entry.topics.includes(name)) entry.topics.push(name);
}
for (const entry of Object.values(threads)) entry.topics.sort();
const snapshot: BoardSnapshot = { capturedAt: new Date().toISOString(), url, threads };
mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
const tmp = `${out}.${process.pid}.tmp`;
writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
chmodSync(tmp, 0o600);
renameSync(tmp, out);
const ticketed = Object.values(threads).filter((t) => t.ticket).length;
const topical = Object.values(threads).filter((t) => t.topics.length).length;
console.log(`board snapshot: ${Object.keys(threads).length} threads, ${ticketed} with ticket, ${topical} with topic -> ${out}`);
