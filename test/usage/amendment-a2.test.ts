/**
 * RED: plan Amendment A2 (A2.1 - A2.4): antigravity + gemini usage readers and antigravity store discovery.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../src/config/types";
import type { UsageEvent } from "../../src/usage/types";
import {
  IN, OUT, PROMPT, SECRET, WINDOW, agyOther, agyStep, agySummariesDb, agyTranscript, amt, captureStderr, ctx,
  expectAmount, geminiJson, geminiJsonl, load, tmp, tokensOf, touch, writeText,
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

function expectNoLeak(result: unknown): void {
  const json = JSON.stringify(result);
  expect(json).not.toContain(PROMPT);
  expect(json).not.toContain(SECRET);
}

const byRequestId = (events: UsageEvent[]): UsageEvent[] => [...events].sort((a, b) => a.requestId!.localeCompare(b.requestId!));

function expectMissingRootFails(r: any): void {
  expect(r.source.failed).toBeTruthy();
  expect(r.events).toEqual([]);
  expect(r.requestSessions).toEqual([]);
  expectAmount(expect, r.source.raw, amt(0, 0));
  expectAmount(expect, r.source.shipped, amt(0, 0));
}

// ------------------------------------------------------------------ antigravity fixture
const SID_A = "11111111-1111-4111-8111-111111111111";
const SID_B = "22222222-2222-4222-8222-222222222222";
const SID_C = "33333333-3333-4333-8333-333333333333";
const T1 = "2026-12-20T10:00:01.000Z";
const T2 = "2026-12-20T10:00:02.000Z";
const T3 = "2026-12-20T10:00:03.000Z";

/**
 * Tokens = input + output + cache_read + cache_write (reasoning is always 0).
 *   A step 1 first line = 100 + 10 + 1000      = 1110  (superseded)
 *   A step 1 last line  = 100 + 50 + 1000      = 1150
 *   A step 2            = 200 + 30 + 0 + 7     =  237
 *   B step 1            =   5 +  6             =   11
 *   B step 2 (OUT)      = 400 + 100            =  500  (out of window)
 *   B step 3 (no model) =   1 +  2             =    3
 *   B step 4            =   1 +  1             =    2
 *   raw 7 / 3013; superseded 1 / 1110; outOfWindow 1 / 500; shipped 5 / 1403
 */
function agyFixture(): string {
  const agy = join(root, "agy");
  agyTranscript(agy, SID_A, [
    agyOther(0),
    agyStep({ step: 1, ts: T1, model: "gemini-test-high", input: 100, output: 10, cacheRead: 1000 }),
    agyStep({ step: 1, ts: T2, model: "gemini-test-high", input: 100, output: 50, cacheRead: 1000 }),
    agyOther(9, "SYSTEM_MESSAGE"),
    agyStep({ step: 2, ts: T3, model: "claude-test", input: 200, output: 30, cacheRead: 0, cacheWrite: 7 }),
  ]);
  // ignored: transcript_full.jsonl wins over transcript.jsonl
  agyTranscript(agy, SID_A, [agyStep({ step: 7, model: "gemini-test-high", input: 90000, output: 1 })], "transcript.jsonl");
  agyTranscript(agy, SID_B, [
    agyOther(0),
    agyStep({ step: 1, model: "gpt-test", input: 5, output: 6 }),
    agyStep({ step: 2, ts: OUT, model: "gpt-test", input: 400, output: 100 }),
    agyStep({ step: 3, input: 1, output: 2 }),
    agyStep({ step: 4, model: "mystery-1", input: 1, output: 1 }),
  ], "transcript.jsonl");
  // ignored: not a session id
  agyTranscript(agy, "not-a-uuid", [agyStep({ step: 1, model: "gemini-test-high", input: 70000, output: 1 })]);
  agySummariesDb(agy, [[SID_A, ["file:///x/proj-agy", "file:///x/second"]]]);
  return agy;
}

function checkAgy(r: any, alias: string, host: string): void {
  expect(r.source.failed).toBeNull();
  expect(r.source.source).toBe(`antigravity:${alias}`);
  expect(r.source.host).toBe(host);
  const events = byRequestId(r.events);
  expect(events.map((e) => e.requestId)).toEqual([`${SID_A}#1`, `${SID_A}#2`, `${SID_B}#1`, `${SID_B}#3`, `${SID_B}#4`]);
  expect(events[0]).toMatchObject({
    host, agent: "antigravity", alias, sessionId: SID_A, granularity: "request", ts: T2, provider: "google",
    model: "gemini-test-high", project: "proj-agy", input: 100, output: 50, cacheRead: 1000, cacheWrite: 0,
    reasoning: 0, totalOnly: null, measuredUsd: null,
  });
  expect(events[1]).toMatchObject({
    sessionId: SID_A, ts: T3, provider: "anthropic", model: "claude-test", project: "proj-agy",
    input: 200, output: 30, cacheRead: 0, cacheWrite: 7,
  });
  expect(events[2]).toMatchObject({
    sessionId: SID_B, provider: "openai", model: "gpt-test", project: null, input: 5, output: 6, cacheRead: 0, cacheWrite: 0,
  });
  expect(events[3]).toMatchObject({ provider: null, model: null, project: null });
  expect(events[4]).toMatchObject({ provider: null, model: "mystery-1" });
  expect(events.map(tokensOf)).toEqual([1150, 237, 11, 3, 2]);
  expectAmount(expect, r.source.raw, amt(7, 3013));
  expectAmount(expect, r.source.superseded, amt(1, 1110));
  expectAmount(expect, r.source.outOfWindow, amt(1, 500));
  expectAmount(expect, r.source.undated, amt(0, 0));
  expectAmount(expect, r.source.shipped, amt(5, 1403));
  expect([...r.requestSessions].sort()).toEqual([`antigravity|${SID_A}`, `antigravity|${SID_B}`]);
  expectNoLeak(r);
}

// ------------------------------------------------------------------ A2.1
describe("A2.1 extractAntigravityUsage", () => {
  const extract = async () => (await load("usage/extract")).extractAntigravityUsage;

  test("events per step (last line wins), source buckets, project, provider, no text", async () => {
    const fn = await extract();
    checkAgy(fn(agyFixture(), ctx("antigravity", "agy")), "agy", "main2");
  });

  test("no conversation_summaries.db -> project null, source not failed", async () => {
    const fn = await extract();
    const agy = join(root, "agy");
    agyTranscript(agy, SID_A, [agyStep({ step: 1, model: "gemini-test", input: 5, output: 6 })]);
    const r = fn(agy, ctx("antigravity", "agy"));
    expect(r.source.failed).toBeNull();
    expect(r.events.map((e: UsageEvent) => e.project)).toEqual([null]);
    expectAmount(expect, r.source.shipped, amt(1, 11));
  });

  test("a transcript last written before `since` is skipped", async () => {
    // A: 5 + 6 = 11 counted; C: mtime before since -> neither raw nor shipped
    const fn = await extract();
    const agy = join(root, "agy");
    agyTranscript(agy, SID_A, [agyStep({ step: 1, model: "gemini-test", input: 5, output: 6 })]);
    touch(agyTranscript(agy, SID_C, [agyStep({ step: 1, model: "gemini-test", input: 800, output: 1 })]), OUT);
    const r = fn(agy, ctx("antigravity", "agy"));
    expect(r.events.map((e: UsageEvent) => e.requestId)).toEqual([`${SID_A}#1`]);
    expectAmount(expect, r.source.raw, amt(1, 11));
  });

  test("missing root -> failed source, no throw", async () => {
    const fn = await extract();
    expectMissingRootFails(quiet(() => fn(join(root, "nope"), ctx("antigravity", "agy"))));
  });
});

// ------------------------------------------------------------------ gemini fixture
/**
 * input = max(0, input - cached + tool); reasoning = thoughts; cacheRead = cached.
 *   json  gm1 (index 1):  1000-600+5 = 405; 405 + 50 + 20 + 600 = 1075
 *   json  no id (index 2): max(0, 10-30+0) = 0; 0 + 4 + 0 + 30  =   34
 *   jsonl gl1:             200-0+3    = 203; 203 + 30 + 7 + 0   =  240
 *   jsonl gl2 (OUT):       100 + 1                              =  101
 *   raw 4 / 1450; outOfWindow 1 / 101; shipped 3 / 1349
 */
function geminiFixture(): string {
  const tmpRoot = join(root, "gemini-tmp");
  geminiJson(tmpRoot, "proj-json", "g-json", [
    { id: "u1", type: "user" },
    { id: "gm1", ts: T1, model: "gemini-test", tokens: { input: 1000, output: 50, cached: 600, thoughts: 20, tool: 5 } },
    { ts: T2, tokens: { input: 10, output: 4, cached: 30, thoughts: 0, tool: 0 } },
    { id: "gm-no-tokens", model: "gemini-test" },
  ]);
  geminiJsonl(tmpRoot, "proj-lines", "g-lines", [
    { id: "u1", type: "user" },
    { id: "gl1", ts: T3, model: "gemini-test", tokens: { input: 200, output: 30, cached: 0, thoughts: 7, tool: 3 } },
    { id: "gl-no-tokens", model: "gemini-test" },
    { id: "gl2", ts: OUT, model: "gemini-test", tokens: { input: 100, output: 1, cached: 0, thoughts: 0, tool: 0 } },
  ]);
  writeText(join(tmpRoot, "proj-empty", "notes.txt"), PROMPT);
  return tmpRoot;
}

function checkGemini(r: any, alias: string, host: string): void {
  expect(r.source.failed).toBeNull();
  expect(r.source.source).toBe(`gemini:${alias}`);
  expect(r.source.host).toBe(host);
  const events = byRequestId(r.events);
  expect(events.map((e) => e.requestId)).toEqual(["g-json#2", "gl1", "gm1"]);
  expect(events[0]).toMatchObject({
    host, agent: "gemini", alias, sessionId: "g-json", granularity: "request", ts: T2, provider: "google", model: null,
    project: "proj-json", input: 0, output: 4, reasoning: 0, cacheRead: 30, cacheWrite: 0, totalOnly: null, measuredUsd: null,
  });
  expect(events[1]).toMatchObject({
    sessionId: "g-lines", ts: T3, provider: "google", model: "gemini-test", project: "proj-lines",
    input: 203, output: 30, reasoning: 7, cacheRead: 0, cacheWrite: 0,
  });
  expect(events[2]).toMatchObject({
    sessionId: "g-json", ts: T1, provider: "google", model: "gemini-test", project: "proj-json",
    input: 405, output: 50, reasoning: 20, cacheRead: 600, cacheWrite: 0,
  });
  expect(events.map(tokensOf)).toEqual([34, 240, 1075]);
  expectAmount(expect, r.source.raw, amt(4, 1450));
  expectAmount(expect, r.source.superseded, amt(0, 0));
  expectAmount(expect, r.source.outOfWindow, amt(1, 101));
  expectAmount(expect, r.source.undated, amt(0, 0));
  expectAmount(expect, r.source.shipped, amt(3, 1349));
  expect([...r.requestSessions].sort()).toEqual(["gemini|g-json", "gemini|g-lines"]);
  expectNoLeak(r);
}

// ------------------------------------------------------------------ A2.2
describe("A2.2 extractGeminiUsage", () => {
  const extract = async () => (await load("usage/extract")).extractGeminiUsage;

  test(".json and .jsonl chats: token mapping, request ids, project, messages without tokens skipped", async () => {
    const fn = await extract();
    checkGemini(fn(geminiFixture(), ctx("gemini", "g")), "g", "main2");
  });

  test("missing root -> failed source, no throw", async () => {
    const fn = await extract();
    expectMissingRootFails(quiet(() => fn(join(root, "nope"), ctx("gemini", "g"))));
  });
});

// ------------------------------------------------------------------ A2.3
describe("A2.3 adapters expose getUsage over their root", () => {
  test("createGeminiAdapter.getUsage = extractGeminiUsage with host \"\"", async () => {
    const { createGeminiAdapter } = await load("adapters/gemini");
    const path = geminiFixture();
    const adapter = createGeminiAdapter({ agent: "gemini", alias: "g", enabled: true, path });
    expect(typeof adapter.getUsage).toBe("function");
    const got = adapter.getUsage(WINDOW);
    checkGemini(got, "g", "");
    const { extractGeminiUsage } = await load("usage/extract");
    expect(got).toEqual(extractGeminiUsage(path, ctx("gemini", "g", "")));
  });

  test("createAntigravityAdapter.getUsage = extractAntigravityUsage with host \"\"", async () => {
    const { createAntigravityAdapter } = await load("adapters/antigravity");
    const path = agyFixture();
    const adapter = createAntigravityAdapter({ agent: "antigravity", alias: "agy", enabled: true, path });
    expect(typeof adapter.getUsage).toBe("function");
    const got = adapter.getUsage(WINDOW);
    checkAgy(got, "agy", "");
    const { extractAntigravityUsage } = await load("usage/extract");
    expect(got).toEqual(extractAntigravityUsage(path, ctx("antigravity", "agy", "")));
  });
});

// ------------------------------------------------------------------ A2.4
describe("A2.4 discoverAntigravityStores", () => {
  const gem = (name: string) => join(root, ".gemini", name);
  const store = (name: string) => mkdirSync(join(gem(name), "brain"), { recursive: true });
  const config = (...agents: Record<string, unknown>[]) => ({ agents }) as unknown as Config;
  const entry = (name: string) => ({ agent: "antigravity", alias: name, enabled: true, path: gem(name) });
  const none = config({ agent: "opencode", alias: "default", enabled: true });
  const pathless = { agent: "antigravity", alias: "antigravity", enabled: true };

  async function discover(cfg: Config): Promise<{ agent: string; alias: string; enabled: boolean; path: string }[]> {
    const { discoverAntigravityStores } = await load("usage/collect");
    return [...discoverAntigravityStores(root, cfg)].sort((a, b) => a.alias.localeCompare(b.alias));
  }

  test("every .gemini/antigravity* dir with brain/; configured default (no path) skipped; no brain/ ignored", async () => {
    ["antigravity", "antigravity-cli", "antigravity-x", "tmp"].forEach(store);
    mkdirSync(gem("antigravity-nobrain"), { recursive: true });
    symlinkSync(gem("antigravity"), gem("antigravity-zdefault"));
    expect(await discover(config(pathless))).toEqual([entry("antigravity-cli"), entry("antigravity-x")]);
  });

  test("no configured antigravity entry -> the default dir is discovered too", async () => {
    ["antigravity", "antigravity-cli"].forEach(store);
    expect(await discover(none)).toEqual([entry("antigravity"), entry("antigravity-cli")]);
  });

  test("a configured path is skipped by real path; the default dir is then appended", async () => {
    ["antigravity", "antigravity-x"].forEach(store);
    expect(await discover(config(entry("antigravity-x")))).toEqual([entry("antigravity")]);
  });

  test("a symlinked duplicate is counted once", async () => {
    store("antigravity-x");
    symlinkSync(gem("antigravity-x"), gem("antigravity-zlink"));
    const found = await discover(none);
    expect(found.length).toBe(1);
    expect(realpathSync(found[0].path)).toBe(gem("antigravity-x"));
  });

  test("no ~/.gemini -> empty", async () => {
    expect(await discover(none)).toEqual([]);
  });

  test("loadUsageRuntime appends the discovered stores; their adapters have getUsage", async () => {
    ["antigravity", "antigravity-cli"].forEach(store);
    const cwd = join(root, "cwd");
    writeText(join(cwd, "oas.config.yaml"), "agents:\n  - agent: antigravity\n    alias: antigravity\n    enabled: true\n");
    const { loadUsageRuntime } = await load("usage/collect");
    const { config: cfg, registry } = quiet<any>(() => loadUsageRuntime(cwd, root));
    const agy = cfg.agents.filter((a: any) => a.agent === "antigravity");
    expect(agy.map((a: any) => a.alias).sort()).toEqual(["antigravity", "antigravity-cli"]);
    expect(agy.find((a: any) => a.alias === "antigravity-cli").path).toBe(gem("antigravity-cli"));
    const handle = registry.adapters.find((a: any) => a.agent === "antigravity" && a.alias === "antigravity-cli");
    expect(typeof handle?.getUsage).toBe("function");
  });
});
