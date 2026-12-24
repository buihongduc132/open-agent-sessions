/**
 * Per-file digest of a pi session JSONL, cached by path + size + mtime (issue #71):
 * listing must not re-read every session file on every run.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeTimestamp } from "../core/normalize";
import { computeFingerprint } from "../shared/fingerprint";
import { createRowCache } from "../stats/rowcache";
import { forEachJsonlLine, maxIso, minIso } from "./fs-utils";

/** Bump when digestPiFile changes what it returns, so old entries are not served. */
const PARSER_VERSION = "pi-list-2";
/** Save progress every N new digests, so a run killed by a timeout is not lost. */
const FLUSH_EVERY = 200;

export interface PiDigest {
  title?: string;
  parentSessionId?: string;
  messageCount: number;
  min?: string;
  max?: string;
}

export interface PiDigests {
  of(filePath: string, sessionId: string): PiDigest;
  /** `complete` = every session file was visited, so entries of deleted files can be dropped. */
  close(opts?: { complete: boolean }): void;
}

export function openPiDigests(alias: string, baseDir?: string): PiDigests {
  const base = baseDir ?? join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "oas");
  const cache = createRowCache<PiDigest>(join(base, "list", `pi-${encodeURIComponent(alias)}`));
  const seen = new Set<string>();
  let added = 0;

  return {
    of(filePath, sessionId) {
      // Stat before reading: a file that grows while we read misses the cache next time.
      const st = statSync(filePath, { bigint: true });
      const fp = computeFingerprint(filePath, Number(st.size), st.mtimeNs, PARSER_VERSION);
      seen.add(fp);
      const hit = cache.get(fp);
      if (hit) return hit;
      const digest = digestPiFile(filePath, sessionId);
      cache.set(fp, digest);
      added += 1;
      if (added % FLUSH_EVERY === 0) void cache.flush();
      return digest;
    },
    close(opts) {
      if (opts?.complete) cache.retain?.(seen);
      void cache.flush();
    },
  };
}

type PiLine = {
  type?: string;
  parentSession?: unknown;
  timestamp?: string;
  message?: { role?: string; content?: unknown };
};

function digestPiFile(filePath: string, sessionId: string): PiDigest {
  const digest: PiDigest = { messageCount: 0 };
  let lineNo = 0;

  forEachJsonlLine(filePath, (raw) => {
    lineNo += 1;
    let record: PiLine;
    try {
      record = JSON.parse(raw) as PiLine;
    } catch {
      return;
    }

    // In pi JSONL, message.parentId is intra-session DAG linking; only
    // session.parentSession identifies a forked parent session.
    if (
      !digest.parentSessionId &&
      record.type === "session" &&
      typeof record.parentSession === "string"
    ) {
      digest.parentSessionId = record.parentSession.trim() || undefined;
    }

    if (record.timestamp) {
      const context = `Pi timestamp invalid for ${sessionId} at ${filePath}:${lineNo}`;
      const iso = normalizeTimestamp(record.timestamp, context);
      digest.min = digest.min ? minIso(digest.min, iso) : iso;
      digest.max = digest.max ? maxIso(digest.max, iso) : iso;
    }

    if (record.type === "message" && record.message) {
      digest.messageCount += 1;
      if (!digest.title && record.message.role === "user") {
        digest.title = titleOf(record.message.content);
      }
    }
  });

  return digest;
}

function titleOf(content: unknown): string | undefined {
  if (Array.isArray(content)) {
    const part = content.find(
      (c): c is { type: "text"; text: string } =>
        c?.type === "text" && typeof c.text === "string" && c.text.length > 0,
    );
    return part?.text.slice(0, 120);
  }
  return typeof content === "string" && content.trim().length > 0 ? content.slice(0, 120) : undefined;
}
