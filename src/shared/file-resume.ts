/**
 * "Is this append-only file still the one read last time?" for incremental JSONL readers
 * (usage claude cache, uses ledger): sha1 of the head and of the bytes before the consumed offset.
 */
import { readSync } from "node:fs";

export const PROBE_BYTES = 4096;

export interface ResumePoint {
  size: number;
  /** Bytes consumed (always at a line boundary). */
  offset: number;
  /** sha1 of the first min(PROBE_BYTES, size) bytes when read. */
  head: string;
  /** sha1 of the (up to) PROBE_BYTES bytes before `offset`. */
  tail: string;
}

/** sha1 of bytes [start, end) of an open file. */
export function hashRange(fd: number, start: number, end: number): string {
  const len = Math.max(0, end - start);
  const buf = new Uint8Array(len);
  let got = 0;
  while (got < len) {
    const r = readSync(fd, buf, got, len - got, start + got);
    if (r <= 0) break;
    got += r;
  }
  return new Bun.CryptoHasher("sha1").update(buf.subarray(0, got)).digest("hex");
}

export function headHash(fd: number, size: number): string {
  return hashRange(fd, 0, Math.min(PROBE_BYTES, size));
}

export function tailHash(fd: number, offset: number): string {
  return hashRange(fd, Math.max(0, offset - PROBE_BYTES), offset);
}

/** true when the file grew (or kept its size) and its head and consumed tail are unchanged. */
export function canResume(fd: number, size: number, prev: ResumePoint): boolean {
  return size >= prev.size && prev.offset <= size && headHash(fd, prev.size) === prev.head && tailHash(fd, prev.offset) === prev.tail;
}
