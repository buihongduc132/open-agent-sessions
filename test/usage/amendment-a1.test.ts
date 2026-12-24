/**
 * RED: plan Amendment A1 (A1.1 - A1.4, A1.6).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterHandle, AdapterRegistry } from "../../src/core/types";
import type { UsageEvent, UsagePayload } from "../../src/usage/types";
import {
  IN, OUT, PRICES, PROMPT, SECRET, WINDOW, amt, captureStderr, claudeRec, ctx, expectAmount, load, piFile, tmp,
  tokensOf, writeJsonl, writeText, zcodeDb, type ZcodeRow,
} from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

/** Run `fn` with stderr captured. */
function quiet<T>(fn: () => T): T {
  const cap = captureStderr();
  try {
    return fn();
  } finally {
    cap.stop();
  }
}

// ------------------------------------------------------------------ A1.1
describe("A1.1 every configured adapter appears in sources", () => {
  const opts = () => ({ stateDir: join(root, "state"), quotaPath: join(root, "no-quota.json") });
  const collect = async (registry: AdapterRegistry): Promise<UsagePayload> => {
    const { collectLocalUsage } = await load("usage/collect");
    return quiet(() => collectLocalUsage(registry, "main2", WINDOW, opts()));
  };
  const handle = (agent: string, alias: string, version: string, extra: Record<string, unknown> = {}): AdapterHandle =>
    ({ agent, alias, version, listSessions: async () => [], ...extra }) as unknown as AdapterHandle;

  function expectFailedZero(p: UsagePayload, source: string, message: string): void {
    const s = p.sources.find((x) => x.source === source);
    expect(s).toBeDefined();
    expect(s!.host).toBe("main2");
    expect(s!.failed).toContain(message);
    for (const bucket of [s!.raw, s!.superseded, s!.outOfWindow, s!.undated, s!.shipped]) expectAmount(expect, bucket, amt(0, 0));
  }

  test("broken adapter and adapter without a usage reader -> failed sources; report incomplete", async () => {
    const registry: AdapterRegistry = {
      adapters: [
        handle("hermes", "h", "0.0.0-broken", {
          listSessionsByTimeRange: () => {
            throw new Error("[hermes:h] database not found: /x");
          },
        }),
        handle("gemini", "g", "1"),
      ],
    };
    const p = await collect(registry);
    expect(p.sources.map((s) => s.source).sort()).toEqual(["gemini:g", "hermes:h"]);
    expectFailedZero(p, "hermes:h", "database not found");
    expectFailedZero(p, "gemini:g", "no usage reader");
    expect(p.events).toEqual([]);

    const { buildUsageReport } = await load("usage/rollup");
    const r = buildUsageReport({
      payloads: [p], offline: [], groupBy: ["host"], window: WINDOW, board: null, boardPath: "/b.json", prices: PRICES, generatedAt: IN,
    });
    expect(r.reconcile.complete).toBe(false);
    expect([...r.reconcile.failedSources].sort()).toEqual(["main2/gemini:g", "main2/hermes:h"]);
  });

  test("real registry + broken adapter -> the construction error reaches the failed source", async () => {
    const { createAdapterRegistry } = await load("core/registry");
    const { createBrokenAdapter } = await load("adapters/broken");
    const registry = createAdapterRegistry(
      { agents: [{ agent: "hermes", alias: "h", enabled: true }] },
      { hermes: () => createBrokenAdapter("[hermes:h]", new Error("database not found: /x")) },
    );
    const p = await collect(registry);
    expectFailedZero(p, "hermes:h", "database not found");
  });
});

// ------------------------------------------------------------------ A1.2
describe("A1.2 zcode request-level usage from model_usage", () => {
  const inMs = Date.parse(IN);
  const outMs = Date.parse(OUT);
  /**
   * mu-1 (in window):  input 1000 - cr 600 - cw 100 = 300; output 50 - reasoning 10 = 40
   *                    300 + 40 + 600 + 100 + 10 = 1050
   * mu-2 (out window): 200 + 20 = 220                              (session zs-2)
   * mu-3 (completed_at null): input 10 - cr 30 -> 0; output 5 - reasoning 8 -> 0
   *                    0 + 0 + 30 + 0 + 8 = 38
   * raw 3 / 1308; outOfWindow 1 / 220; shipped 2 / 1088
   */
  const rows: ZcodeRow[] = [
    { id: "mu-1", session: "zs-1", started: inMs, completed: inMs + 5000, input: 1000, output: 50, reasoning: 10, cacheRead: 600, cacheWrite: 100 },
    { id: "mu-2", session: "zs-2", started: outMs, completed: outMs + 5000, input: 200, output: 20 },
    { id: "mu-3", session: "zs-1", started: inMs + 60_000, completed: null, input: 10, output: 5, reasoning: 8, cacheRead: 30 },
  ];

  function check(r: any, alias: string, host: string): void {
    expect(r.source.failed).toBeNull();
    expect(r.source.source).toBe(`zcode:${alias}`);
    const events: UsageEvent[] = [...r.events].sort((a, b) => a.requestId!.localeCompare(b.requestId!));
    expect(events.map((e) => e.requestId)).toEqual(["mu-1", "mu-3"]);
    expect(events[0]).toMatchObject({
      host, agent: "zcode", alias, sessionId: "zs-1", granularity: "request", provider: "zai", model: "glm-test",
      project: "proj-zeta", ts: new Date(inMs + 5000).toISOString(),
      input: 300, output: 40, reasoning: 10, cacheRead: 600, cacheWrite: 100, totalOnly: null, measuredUsd: null,
    });
    // completed_at null -> ts = started_at; negative differences clamp to 0
    expect(events[1]).toMatchObject({
      ts: new Date(inMs + 60_000).toISOString(), input: 0, output: 0, reasoning: 8, cacheRead: 30, cacheWrite: 0,
    });
    expect(events.map(tokensOf)).toEqual([1050, 38]);
    expectAmount(expect, r.source.raw, amt(3, 1308));
    expectAmount(expect, r.source.superseded, amt(0, 0));
    expectAmount(expect, r.source.outOfWindow, amt(1, 220));
    expectAmount(expect, r.source.undated, amt(0, 0));
    expectAmount(expect, r.source.shipped, amt(2, 1088));
    expect([...r.requestSessions].sort()).toEqual(["zcode|zs-1", "zcode|zs-2"]);
    const json = JSON.stringify(r);
    expect(json).not.toContain(PROMPT);
    expect(json).not.toContain(SECRET);
  }

  test("extractZcodeUsage: event fields, source buckets, pre-window requestSessions", async () => {
    const { extractZcodeUsage } = await load("usage/extract");
    const db = zcodeDb(join(root, "db.sqlite"), rows);
    check(extractZcodeUsage(db, ctx("zcode", "z")), "z", "main2");
  });

  test("corrupt DB and DB without model_usage -> failed source, no throw", async () => {
    const { extractZcodeUsage } = await load("usage/extract");
    const corrupt = writeText(join(root, "corrupt.sqlite"), "this is not a sqlite database\n".repeat(50));
    const empty = writeText(join(root, "empty.sqlite"), "");
    for (const path of [corrupt, empty]) {
      const r: any = quiet(() => extractZcodeUsage(path, ctx("zcode", "z")));
      expect(r.source.failed).toBeTruthy();
      expect(r.events).toEqual([]);
      expectAmount(expect, r.source.raw, amt(0, 0));
    }
  });

  test("createZcodeAdapter exposes getUsage (host left empty for the collector)", async () => {
    const { createZcodeAdapter } = await load("adapters/zcode");
    const dbPath = zcodeDb(join(root, "db.sqlite"), rows);
    const adapter = createZcodeAdapter({ agent: "zcode", alias: "z", enabled: true }, { dbPath });
    try {
      expect(typeof adapter.getUsage).toBe("function");
      check(adapter.getUsage(WINDOW), "z", "");
    } finally {
      adapter.destroy?.();
    }
  });
});

// ------------------------------------------------------------------ A1.3
describe("A1.3 claude cache identity", () => {
  const rec = (id: string, input: number, output: number) => claudeRec({ id, session: "s", input, output });
  const lines = (records: unknown[]) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

  async function warmAndCold(file: string, before: unknown[], after: unknown[]) {
    const { claudeUsageCache, extractClaudeUsage } = await load("usage/extract");
    const cachePath = join(root, "cache", "claude-main.json");
    writeJsonl(file, before);
    extractClaudeUsage([file], ctx("claude"), claudeUsageCache(cachePath));
    const oldSize = statSync(file).size;
    writeFileSync(file, lines(after));
    expect(statSync(file).size).toBeGreaterThan(oldSize);
    return {
      warm: extractClaudeUsage([file], ctx("claude"), claudeUsageCache(cachePath)),
      cold: extractClaudeUsage([file], ctx("claude")),
    };
  }
  const ids = (r: any) => r.events.map((e: UsageEvent) => e.requestId);

  test("file replaced by longer different content -> warm read equals cold read", async () => {
    // cold: n1 7+1 = 8, n2 3+4 = 7, n3 5+6 = 11 -> 3 events / 26
    const { warm, cold } = await warmAndCold(join(root, "p", "s.jsonl"), [rec("m1", 1, 2)], [rec("n1", 7, 1), rec("n2", 3, 4), rec("n3", 5, 6)]);
    expect(ids(cold)).toEqual(["n1", "n2", "n3"]);
    expectAmount(expect, cold.source.raw, amt(3, 26));
    expect(warm.events).toEqual(cold.events);
    expect(warm.source).toEqual(cold.source);
  });

  test("same first 4096 bytes, different bytes before the old offset -> read again from 0", async () => {
    // 30 records of 1+1 = 2 tokens (> 8192 bytes). Replacement: records 0..28 unchanged, record 29 -> x29 (9+1 = 10),
    // then y30 (1+1). cold: 29*2 + 10 + 2 = 70 tokens / 31 events
    const same = Array.from({ length: 29 }, (_, i) => rec(`m${String(i).padStart(2, "0")}`, 1, 1));
    const file = join(root, "p", "long.jsonl");
    expect(lines(same).length).toBeGreaterThan(8192);
    const { warm, cold } = await warmAndCold(file, [...same, rec("m29", 1, 1)], [...same, rec("x29", 9, 1), rec("y30", 1, 1)]);
    expectAmount(expect, cold.source.raw, amt(31, 70));
    expect(ids(warm)).toEqual(ids(cold));
    expect(warm.source).toEqual(cold.source);
  });
});

// ------------------------------------------------------------------ A1.4
describe("A1.4 strict CLI args", () => {
  async function run(argv: Record<string, unknown>) {
    const { runUsage } = await load("cli/usage");
    let out = "";
    let err = "";
    let collected = 0;
    const cap = captureStderr();
    try {
      const code: number = await runUsage(
        argv,
        { out: (s: string) => (out += s), err: (s: string) => (err += s) },
        { now: new Date("2026-12-24T12:00:00.000Z"), boardPath: join(root, "no-board.json"), collect: async () => (collected++, { payloads: [], offline: [] }) },
      );
      return { code, out, lines: (err + cap.lines.join("")).split("\n").filter((l) => l.trim()), collected };
    } finally {
      cap.stop();
    }
  }

  const cases: [string, Record<string, unknown>, string][] = [
    ["unknown key --sinse", { sinse: "24h" }, "sinse"],
    ["--since without a value", { since: true }, "--since"],
  ];
  for (const [name, argv, token] of cases) {
    test(`${name} -> exit 2, one stderr line naming the token, nothing collected`, async () => {
      const r = await run(argv);
      expect(r.code).toBe(2);
      expect(r.lines.length).toBe(1);
      expect(r.lines[0]).toContain(token);
      expect(r.out).toBe("");
      expect(r.collected).toBe(0);
    });
  }

  test("every value flag given as boolean throws UsageArgError with token --<flag>; valid flags still parse", async () => {
    const { parseUsageArgs } = await load("cli/usage");
    const { UsageArgError } = await load("usage/types");
    const valid = {
      since: "24h", until: "1h", "group-by": "host", format: "text", "local-only": true,
      "board-snapshot": "/b", "quota-snapshot": "/q", help: true, h: true,
    };
    expect(parseUsageArgs(valid)).toMatchObject({
      since: "24h", until: "1h", groupBy: ["host"], format: "text", localOnly: true, boardPath: "/b", quotaPath: "/q",
    });
    for (const flag of ["board-snapshot", "quota-snapshot", "since", "until", "group-by", "format"]) {
      let thrown: any = null;
      try {
        parseUsageArgs({ [flag]: true });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(UsageArgError);
      expect(thrown.token).toBe(`--${flag}`);
    }
  });

  test("bin/oas usage --since -24h -> exit 2", () => {
    const repo = join(import.meta.dir, "..", "..");
    const p = Bun.spawnSync(["bun", join(repo, "bin", "oas"), "usage", "--since", "-24h"], {
      cwd: root,
      env: { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, ".cache"), OAS_NO_HOSTS: "1" },
    });
    expect(p.exitCode).toBe(2);
    expect(p.stdout.toString()).toBe("");
  }, 30_000);
});

// ------------------------------------------------------------------ A1.6
describe("A1.6 pi default store", () => {
  const entry = { agent: "pi", alias: "pi", enabled: true };
  /** `<home>/<store>/slug-a/x.jsonl` with one assistant message: input 10 + output 5 = 15. */
  const store = (path: string, responseId: string) => piFile(join(path, "slug-a", "x.jsonl"), `s-${responseId}`, [{ id: "e1", responseId, input: 10, output: 5 }]);

  async function usage(e: object): Promise<any> {
    const { createPiAdapter } = await load("adapters/pi");
    return createPiAdapter(e, { homeDir: root, listCacheDir: join(root, "cache"), statsCacheDir: join(root, "cache") }).getUsage(WINDOW);
  }
  const ids = (r: any) => r.events.map((e: UsageEvent) => e.requestId);

  test("only ~/.pi/agent/sessions exists -> its events are shipped; only ~/.pi/sessions -> fallback", async () => {
    store(join(root, ".pi", "agent", "sessions"), "resp-agent");
    const r = await usage(entry);
    expect(ids(r)).toEqual(["resp-agent"]);
    expectAmount(expect, r.source.shipped, amt(1, 15));

    const { rmSync } = await import("node:fs");
    rmSync(join(root, ".pi"), { recursive: true });
    store(join(root, ".pi", "sessions"), "resp-legacy");
    expect(ids(await usage(entry))).toEqual(["resp-legacy"]);
  });

  test("both exist: ~/.pi/agent/sessions wins; a configured path is unchanged", async () => {
    store(join(root, ".pi", "agent", "sessions"), "resp-agent");
    store(join(root, ".pi", "sessions"), "resp-legacy");
    expect(ids(await usage(entry))).toEqual(["resp-agent"]);
    expect(ids(await usage({ ...entry, path: join(root, ".pi", "sessions") }))).toEqual(["resp-legacy"]);
  });
});
