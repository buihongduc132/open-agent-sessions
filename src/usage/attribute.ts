/**
 * Ticket / topic attribution (plan R6): local app ledgers (session -> Slack thread) + board snapshot file
 * (thread -> ticket number, topic tags). No live API.
 */
import { isNetworkPath, NOT_READ } from "../shared/mounts";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BoardSnapshot } from "./types";

export function defaultStateDir(home: string = process.env.HOME || homedir()): string {
  return join(home, ".local", "state");
}

export function defaultBoardPath(home: string = process.env.HOME || homedir()): string {
  return join(home, ".cache", "oas", "board-snapshot.json");
}

/** [sessionId, "channel:thread_ts"] from every `<stateDir>/app-*\/ledger.sqlite3`, oldest link first per file. */
export function readLedgerLinks(stateDir: string): { links: [string, string][]; files: number } {
  const links: [string, string][] = [];
  let files = 0;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(stateDir).filter((d) => d.startsWith("app-")).sort();
  } catch {
    return { links, files };
  }
  for (const dir of dirs) {
    const path = join(stateDir, dir, "ledger.sqlite3");
    if (!existsSync(path)) continue;
    let db: Database | null = null;
    try {
      db = new Database(path, { readonly: true });
      const rows = db
        .query<{ session_id: string; channel: string; thread_ts: string }, []>(
          "SELECT session_id, channel, thread_ts FROM turns WHERE session_id != '' AND channel != '' AND thread_ts != ''" +
            " GROUP BY session_id, channel, thread_ts ORDER BY MIN(rowid)",
        )
        .all();
      for (const r of rows) links.push([r.session_id, `${r.channel}:${r.thread_ts}`]);
      files += 1;
    } catch (error) {
      process.stderr.write(`oas usage: ledger unreadable: ${path} (${(error as Error).message.split("\n")[0]})\n`);
    } finally {
      db?.close();
    }
  }
  return { links, files };
}

/** Board snapshot or null (missing / bad file -> one stderr line). */
export function readBoardSnapshot(path: string): BoardSnapshot | null {
  try {
    if (isNetworkPath(path)) throw new Error(NOT_READ);
    if (!existsSync(path)) {
      process.stderr.write(`oas usage: board snapshot not found: ${path} (ticket = Slack thread key, topic unattributed)\n`);
      return null;
    }
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.threads !== "object" || parsed.threads === null) {
      throw new Error("no threads map");
    }
    return parsed as BoardSnapshot;
  } catch (error) {
    process.stderr.write(`oas usage: board snapshot unreadable: ${path} (${(error as Error).message.split("\n")[0]})\n`);
    return null;
  }
}

/** First linked thread present in the board -> its ticket + first sorted topic; else first thread key, no topic. */
export function attributeTicket(
  sessionId: string,
  linksBySession: Map<string, string[]>,
  board: BoardSnapshot | null,
): { ticket: string | null; topic: string | null } {
  const threads = linksBySession.get(sessionId);
  if (!threads || threads.length === 0) return { ticket: null, topic: null };
  const hit = board ? threads.find((t) => board.threads[t]) : undefined;
  if (hit && board) {
    const entry = board.threads[hit];
    const topics = [...(entry.topics ?? [])].sort();
    return { ticket: entry.ticket ?? hit, topic: topics[0] ?? null };
  }
  return { ticket: threads[0], topic: null };
}
