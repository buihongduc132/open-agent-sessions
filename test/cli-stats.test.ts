import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { runStats } from "../src/cli/stats";
import { NOT_IMPLEMENTED_PREFIX } from "../src/stats/types";

let root: string;
let prevCwd: string;
let prevHome: string | undefined;

function jsonl(path: string, lines: unknown[]): void {
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-cli-stats-")));
  prevCwd = process.cwd();
  prevHome = process.env.HOME;
  process.env.HOME = root;
  const claude = join(root, "claude-home", "projects", "-p");
  mkdirSync(claude, { recursive: true });
  jsonl(join(claude, "s1.jsonl"), [
    { type: "user", cwd: root, timestamp: "2026-12-07T01:00:00Z", message: { role: "user", content: "hi" } },
    {
      type: "assistant",
      cwd: root,
      timestamp: "2026-12-07T01:05:00Z",
      message: { role: "assistant", model: "claude-opus-4", content: [], usage: { input_tokens: 10, output_tokens: 5 } },
    },
  ]);
  writeFileSync(
    join(root, "oas.config.yaml"),
    `host_name: main4\nagents:\n  - agent: claude\n    alias: main\n    enabled: true\n    path: ${join(root, "claude-home")}\n`,
  );
  process.chdir(root);
});
afterEach(() => {
  process.chdir(prevCwd);
  process.env.HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) } };
}

async function runCode(argv: Record<string, string | number | boolean>, c: ReturnType<typeof io>): Promise<number> {
  try {
    return await runStats(argv, c.io);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(NOT_IMPLEMENTED_PREFIX)) throw e;
    throw e;
  }
}

describe("runStats (T7, C12)", () => {
  test("json format: exit 0 and groups[].key.agent on stdout only", async () => {
    const c = io();
    const code = await runCode({ "group-by": "agent", metric: "sessions", format: "json", "local-only": true }, c);
    expect(code).toBe(0);
    const parsed = JSON.parse(c.out.join(""));
    expect(parsed.groups[0].key.agent).toBe("claude");
    expect(parsed.groups[0].cells.sessions.value).toBe(1);
  });

  test("json output contains no title key (G8)", async () => {
    const c = io();
    await runCode({ "group-by": "agent", format: "json", "local-only": true }, c);
    expect(c.out.join("")).not.toContain('"title"');
  });

  test("per-agent row counts go to stderr, never stdout (G13)", async () => {
    const c = io();
    await runCode({ "group-by": "agent", metric: "sessions", format: "json", "local-only": true }, c);
    expect(c.err.join("\n")).toContain("claude:main");
    expect(c.out.join("")).not.toContain("claude:main");
  });

  test("--format rows prints raw SessionStats[] stamped with the host", async () => {
    const c = io();
    const code = await runCode({ format: "rows", "local-only": true }, c);
    expect(code).toBe(0);
    const rows = JSON.parse(c.out.join(""));
    expect(Array.isArray(rows)).toBe(true);
    expect(rows[0].host).toBe("main4");
    expect(rows[0].agent).toBe("claude");
  });

  test("--format text prints a non-JSON table naming the group key", async () => {
    const c = io();
    const code = await runCode({ "group-by": "agent", metric: "sessions", format: "text", "local-only": true }, c);
    expect(code).toBe(0);
    expect(c.out.join("")).toContain("claude");
  });

  test("three axes: exit 2 and one stderr line naming a,b,c; stdout empty", async () => {
    const c = io();
    const code = await runCode({ "group-by": "a,b,c" }, c);
    expect(code).toBe(2);
    const errText = c.err.join("\n");
    expect(errText).toContain("a,b,c");
    expect(errText.trim().split("\n").length).toBe(1);
    expect(c.out.join("")).toBe("");
  });

  test("unknown metric: exit 2 naming the token", async () => {
    const c = io();
    const code = await runCode({ metric: "fuel" }, c);
    expect(code).toBe(2);
    expect(c.err.join("\n")).toContain("fuel");
  });
});

function runBin(args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn("bun", [join(prevCwd, "bin", "oas"), ...args], { cwd: root, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    const t = setTimeout(() => p.kill(), 15000);
    p.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    p.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    p.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

describe("bin/oas stats command (T7, items 22)", () => {
  test("`oas stats --group-by agent --metric sessions --format json --local-only` prints parseable JSON, exit 0", async () => {
    const r = await runBin(
      ["stats", "--group-by", "agent", "--metric", "sessions", "--format", "json", "--local-only"],
      { HOME: root },
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).groups[0].key.agent).toBe("claude");
  });

  test("bad axis list exits 2 through the binary", async () => {
    const r = await runBin(["stats", "--group-by", "a,b,c"], { HOME: root });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("a,b,c");
  });

  test("`oas session list --format json` stays valid JSON and exit 0 (C15)", async () => {
    const r = await runBin(["session", "list", "--format", "json"], { HOME: root });
    expect(r.code).toBe(0);
    expect(() => JSON.parse(r.stdout)).not.toThrow();
  });
});
