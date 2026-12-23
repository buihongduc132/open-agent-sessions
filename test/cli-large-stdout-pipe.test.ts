/**
 * Regression: bin/oas must not truncate piped stdout (process.exit after
 * process.stdout.write cut output at 8192 bytes, which broke ssh host pulls).
 */
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { useTempXdgCache } from "./helpers/temp-cache";

useTempXdgCache();

const REPO = resolve(dirname(import.meta.path as never), "..");

test("session list --format json via pipe is complete for large output", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "oas-bigpipe-"));
  try {
    const sess = join(cwd, "sess");
    mkdirSync(sess, { recursive: true });
    for (let i = 0; i < 600; i += 1) {
      const line = { type: "message", timestamp: `2026-02-01T00:00:${String(i % 60).padStart(2, "0")}Z`, message: { role: "user", content: [{ type: "text", text: `question number ${i} ${"padding ".repeat(20)}` }] } };
      const dir = join(sess, `proj${i}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "sess.jsonl"), JSON.stringify(line) + "\n");
    }
    writeFileSync(join(cwd, "oas.config.yaml"), `agents:\n  - agent: pi\n    alias: pi\n    enabled: true\n    path: ${sess}\n`);
    // Shell pipe (as over ssh): the truncation only shows with a real pipe reader.
    const proc = Bun.spawn(["bash", "-c", `bun "${join(REPO, "bin/oas")}" session list --limit 0 --format json | cat`], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env } });
    const out = await new Response(proc.stdout as ReadableStream).text();
    await proc.exited;
    expect(out.length).toBeGreaterThan(8192);
    expect(JSON.parse(out).length).toBe(600);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
