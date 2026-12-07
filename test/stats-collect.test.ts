import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { collectLocalStats, readSnapshot, resolveHostName, writeSnapshot } from "../src/stats/collect";
import type { AdapterHandle, AdapterRegistry } from "../src/core/types";
import type { AdapterSessionStats, SessionStats } from "../src/stats/types";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-collect-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const SECRET = "SECRET-TITLE-TEXT-99bb";

function stat(id: string, over: Partial<AdapterSessionStats> = {}): AdapterSessionStats {
  return {
    id,
    agent: "claude",
    alias: "main",
    project: "p",
    model: "m",
    started: "2026-12-07T00:00:00.000Z",
    ended: "2026-12-07T01:00:00.000Z",
    messages: 2,
    activeMs: 1000,
    tokens: { total: 5, in: 3, out: 2, cacheRead: null, cacheWrite: null },
    tools: { Bash: 1 },
    mcp: null,
    skills: null,
    ...over,
  };
}

function handle(agent: string, alias: string, getSessionStats?: () => AdapterSessionStats[]): AdapterHandle {
  return {
    agent: agent as never,
    alias,
    version: "1",
    listSessions: async () => [],
    ...(getSessionStats ? { getSessionStats } : {}),
  } as AdapterHandle;
}

function stderrCapture() {
  const lines: string[] = [];
  const w = spyOn(process.stderr, "write").mockImplementation(((s: string | Uint8Array) => {
    lines.push(String(s));
    return true;
  }) as never);
  const e = spyOn(console, "error").mockImplementation(((...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  }) as never);
  return {
    lines,
    stop() {
      w.mockRestore();
      e.mockRestore();
    },
  };
}

describe("resolveHostName (T7)", () => {
  test("uses config.host_name when set", () => {
    expect(resolveHostName({ host_name: "main4" })).toBe("main4");
  });
  test("falls back to the short os hostname", () => {
    expect(resolveHostName({})).toBe(hostname().split(".")[0]);
  });
});

describe("collectLocalStats (T7, G13)", () => {
  test("coverage keyed <agent>:<alias>; hookless adapter counts 0; host stamped", () => {
    const registry: AdapterRegistry = {
      adapters: [
        handle("claude", "main", () => [stat("a"), stat("b"), stat("c")]),
        handle("grok", "grok"),
      ],
    };
    const { rows, coverage } = collectLocalStats(registry, "main4");
    expect(coverage).toEqual({ "claude:main": 3, "grok:grok": 0 });
    expect(rows.length).toBe(3);
    expect(rows.every((r) => r.host === "main4")).toBe(true);
  });

  test("a throwing adapter does not stop the others and one stderr line names its key", () => {
    const registry: AdapterRegistry = {
      adapters: [
        handle("claude", "main", () => {
          throw new Error("boom");
        }),
        handle("pi", "pi", () => [stat("p1", { agent: "pi", alias: "pi" })]),
      ],
    };
    const cap = stderrCapture();
    let out: ReturnType<typeof collectLocalStats>;
    try {
      out = collectLocalStats(registry, "h");
    } finally {
      cap.stop();
    }
    expect(out.rows.map((r) => r.id)).toEqual(["p1"]);
    expect(out.coverage["pi:pi"]).toBe(1);
    const naming = cap.lines.filter((l) => l.includes("claude:main"));
    expect(naming.length).toBe(1);
  });

  test("empty registry gives empty rows and coverage", () => {
    expect(collectLocalStats({ adapters: [] }, "h")).toEqual({ rows: [], coverage: {} });
  });
});

describe("writeSnapshot / readSnapshot (T7, G8)", () => {
  const rows = (): SessionStats[] => [{ ...stat("s1"), host: "main4" }];

  test("writes <dir>/<host>.json with mode 0600 and no title key", () => {
    const dir = join(root, "snap");
    writeSnapshot("main4", rows(), dir);
    const file = join(dir, "main4.json");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain('"title"');
    expect(text).not.toContain(SECRET);
  });

  test("round-trips rows and records an ISO savedAt", () => {
    const dir = join(root, "snap");
    writeSnapshot("main4", rows(), dir);
    const snap = readSnapshot("main4", dir);
    expect(snap?.rows).toEqual(rows());
    expect(new Date(snap!.savedAt).toISOString()).toBe(snap!.savedAt);
  });

  test("missing file and invalid JSON both give null", () => {
    const dir = join(root, "snap");
    expect(readSnapshot("nope", dir)).toBeNull();
    writeFileSync(join(root, "bad.json"), "{not json");
    expect(readSnapshot("bad", root)).toBeNull();
  });

  test("default dir is ~/.cache/oas/stats under HOME", () => {
    const prev = process.env.HOME;
    process.env.HOME = root;
    try {
      writeSnapshot("main4", rows());
      expect(existsSync(join(root, ".cache", "oas", "stats", "main4.json"))).toBe(true);
      expect(readSnapshot("main4")?.rows.length).toBe(1);
    } finally {
      process.env.HOME = prev;
    }
  });
});
