/**
 * Shared filesystem utilities for adapter implementations.
 *
 * DRY consolidation of path resolution, directory walking, JSONL collection,
 * file content search, and ISO timestamp comparison — previously duplicated
 * between claude.ts and codex.ts.
 */

import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

// ============================================================================
// Path Resolution
// ============================================================================

export function resolvePath(pathValue: string, baseDir?: string): string {
  const expanded = expandTilde(pathValue);
  if (isAbsolute(expanded)) {
    return expanded;
  }
  const base = baseDir ?? process.cwd();
  return resolve(base, expanded);
}

export function expandTilde(pathValue: string): string {
  if (pathValue === "~") {
    return homedir();
  }
  if (pathValue.startsWith("~/") || pathValue.startsWith("~\\")) {
    return join(homedir(), pathValue.slice(2));
  }
  return pathValue;
}

export function safeStat(pathValue: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(pathValue);
  } catch {
    return null;
  }
}

// ============================================================================
// JSONL File Collection
// ============================================================================

export function collectJsonlFiles(rootPath: string): string[] {
  const stat = statSync(rootPath);
  if (stat.isFile()) {
    return [rootPath];
  }
  if (!stat.isDirectory()) {
    return [];
  }

  const files: string[] = [];
  walkDir(rootPath, files);
  return files.sort((a, b) => a.localeCompare(b));
}

export function walkDir(dir: string, files: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, files);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      files.push(fullPath);
    }
  }
}

// NOTE: Reads entire file into memory. For session JSONL files (< 50MB typical),
// this is acceptable. Streaming would be needed for files > 100MB.
export function splitJsonlLines(content: string): string[] {
  return content.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}

const LINE_CHUNK_BYTES = 1 << 20;

/**
 * Same lines, same order, as splitJsonlLines of the whole file, but read in chunks,
 * so memory is bounded by the longest line, not by the file size (issue #71).
 * Returning `false` from `fn` stops reading early.
 */
export function forEachJsonlLine(filePath: string, fn: (line: string) => void | boolean): void {
  const fd = openSync(filePath, "r");
  try {
    const chunk = new Uint8Array(LINE_CHUNK_BYTES);
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let partial: Uint8Array[] = [];
    let stopped = false;
    const emit = (tail: Uint8Array): boolean => {
      let bytes = tail;
      if (partial.length > 0) {
        partial.push(tail);
        bytes = new Uint8Array(partial.reduce((total, part) => total + part.length, 0));
        let offset = 0;
        for (const part of partial) {
          bytes.set(part, offset);
          offset += part.length;
        }
        partial = [];
      }
      // "\n" is never part of a multibyte UTF-8 sequence, so a whole line decodes safely.
      const line = decoder.decode(bytes).trim();
      if (line.length > 0 && fn(line) === false) {
        stopped = true;
        return false;
      }
      return true;
    };
    for (;;) {
      const size = readSync(fd, chunk, 0, chunk.length, null);
      if (size === 0) break;
      const data = chunk.subarray(0, size);
      let start = 0;
      for (let end = data.indexOf(10, start); end !== -1; end = data.indexOf(10, start)) {
        if (!emit(data.subarray(start, end))) break;
        start = end + 1;
      }
      if (stopped) break;
      // slice copies: the chunk buffer is reused by the next read.
      if (start < size) partial.push(data.slice(start));
    }
    if (!stopped && partial.length > 0) emit(new Uint8Array(0));
  } finally {
    closeSync(fd);
  }
}

// ============================================================================
// File Content Search
// ============================================================================

export function contentContains(filePath: string, needle: string): boolean {
  try {
    return readFileSync(filePath, "utf8").toLowerCase().includes(needle);
  } catch {
    return false;
  }
}

export function listJsonFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
}

export function containsIgnoreCase(text: string, needle: string): boolean {
  return text.toLowerCase().includes(needle.toLowerCase());
}

// ============================================================================
// ISO Timestamp Helpers
// ============================================================================

export function minIso(a: string, b: string): string {
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

export function maxIso(a: string, b: string): string {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export function sortByIsoDesc<T>(arr: T[], key: keyof T): T[] {
  return [...arr].sort((a, b) => {
    const aVal = String(a[key] ?? "");
    const bVal = String(b[key] ?? "");
    return Date.parse(bVal) - Date.parse(aVal);
  });
}

// ============================================================================
// Safe Text File Read
// ============================================================================

export function readTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
