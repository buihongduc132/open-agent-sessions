/** Cache key of a file: path + size + mtime + parser version (stats row cache, pi list digest). */
import { createHash } from "node:crypto";

/** Compute the cache fingerprint for a session file. */
export function computeFingerprint(
  absPath: string,
  size: number,
  mtimeNs: bigint | number,
  parserVersion: string,
): string {
  const input = `${absPath}|${size}|${mtimeNs.toString()}|${parserVersion}`;
  return createHash("sha256").update(input).digest("hex");
}
