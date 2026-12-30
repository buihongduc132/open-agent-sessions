/**
 * Incremental JSONL reading for `oas skills`: only new complete lines, in chunks (bounded memory), and only lines
 * that hold a needle are decoded and parsed. The needle search runs on a latin1 view of the chunk (1 byte = 1 char,
 * so match positions are byte positions).
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { canResume, headHash, tailHash, type ResumePoint } from "../shared/file-resume";

export interface FileState extends ResumePoint {
  sessionId: string | null;
  cwd: string | null;
  /** Time given to records that have none (grok); the first value is kept. */
  ts?: string;
  /** mtime when read; with the same size the file is not opened again. */
  mtimeMs?: number;
}

const CHUNK = 4 * 1024 * 1024;
const NEWLINE = 0x0a;
let shared: Buffer | null = null;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const compiled = new Map<readonly string[], RegExp>();

function needleRe(needles: readonly string[]): RegExp {
  let re = compiled.get(needles);
  if (!re) {
    // needles are compared with raw bytes: take their utf8 bytes in the same latin1 view
    re = new RegExp(needles.map((n) => escapeRe(Buffer.from(n, "utf8").toString("latin1"))).join("|"), "g");
    compiled.set(needles, re);
  }
  return re;
}

/** `lines` ends with a newline. Calls `onLine(start, end)` once per line that holds a needle and no skip mark. */
function matchLines(lines: string, re: RegExp, skip: readonly string[], onLine: (start: number, end: number) => void): void {
  re.lastIndex = 0;
  for (let m = re.exec(lines); m; m = re.exec(lines)) {
    const start = lines.lastIndexOf("\n", m.index) + 1;
    const found = lines.indexOf("\n", m.index);
    const end = found < 0 ? lines.length : found;
    const line = lines.slice(start, end);
    if (!skip.some((s) => line.includes(s))) onLine(start, end);
    re.lastIndex = end + 1;
    if (end >= lines.length) break;
  }
}

/**
 * The complete lines of an open file from byte `from`, in chunks (bounded memory). `onLines` gets each run of lines
 * as a latin1 view (1 byte = 1 char) that ends with a newline, and the buffer it is a view of. Returns the position
 * after the last complete line.
 */
export function eachLine(fd: number, from: number, size: number, onLines: (view: string, buf: Buffer) => void): number {
  let buf = (shared ??= Buffer.allocUnsafe(CHUNK));
  let pos = from;
  while (pos < size) {
    const want = Math.min(buf.length, size - pos);
    let got = 0;
    while (got < want) {
      const r = readSync(fd, buf as unknown as Uint8Array, got, want - got, pos + got);
      if (r <= 0) break;
      got += r;
    }
    if (got === 0) break;
    const lastNl = buf.subarray(0, got).lastIndexOf(NEWLINE);
    if (lastNl < 0) {
      if (got < buf.length) break; // unfinished last line: next run
      buf = Buffer.allocUnsafe(buf.length * 2); // one line longer than the buffer
      continue;
    }
    onLines(buf.toString("latin1", 0, lastNl + 1), buf);
    pos += lastNl + 1;
    if (buf.length > CHUNK) buf = shared!;
  }
  return pos;
}

/**
 * Read `file` from `state.offset` (from 0 when head or tail changed) up to the last complete line. The state passed
 * to `onRecord` is the returned one, so `sessionId` / `cwd` set there are kept. `api-request-blob` lines and lines
 * holding a `skip` mark are never parsed; bad JSON lines are ignored.
 */
export function readNewLines(
  file: string,
  state: FileState | null,
  needles: readonly string[],
  onRecord: (rec: Record<string, unknown>, state: FileState) => void,
  skip: readonly string[] = [],
): FileState {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const next: FileState =
      state && canResume(fd, size, state)
        ? { ...state }
        : { size: 0, offset: 0, head: "", tail: "", sessionId: null, cwd: null };
    const re = needleRe(needles);
    const marks = ['"type":"api-request-blob"', ...skip];
    const pos = eachLine(fd, next.offset, size, (view, buf) => {
      matchLines(view, re, marks, (start, end) => {
        let rec: unknown;
        try {
          rec = JSON.parse(buf.toString("utf8", start, end));
        } catch {
          return;
        }
        if (rec && typeof rec === "object" && !Array.isArray(rec)) onRecord(rec as Record<string, unknown>, next);
      });
    });
    next.offset = pos;
    next.size = size;
    next.head = headHash(fd, size);
    next.tail = tailHash(fd, pos);
    return next;
  } finally {
    closeSync(fd);
  }
}
