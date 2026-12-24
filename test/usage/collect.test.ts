/**
 * RED: collectors, adapter wiring and claude store discovery (R4, R6c, R10).
 * Discovery target: the NEW function `discoverClaudeStores(home, config)` exported by src/usage/collect.ts
 * (withDefaultClaude keeps its locked contract in test/stats-runtime-defaults.test.ts). It returns the claude
 * AgentEntry objects `{agent:"claude", alias, enabled:true, path:<dir>/projects}` to APPEND to config.agents;
 * alias = dir suffix (`.claude` -> "main", `.claude-x` -> "x").
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../src/config/types";
import type { AdapterHandle, AdapterRegistry } from "../../src/core/types";
import type { UsageEvent, UsagePayload } from "../../src/usage/types";
import {
  IN_S, OUT, IN, PRICES, QUOTA_AT, WINDOW, amt, captureStderr, claudeStreamRecords, codexDb, codexRollout, ctx, ev,
  expectAmount, ledger, load, payload, quotaFile, src, tmp, writeJsonl,
} from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

const collect = () => load("usage/collect");
const opts = () => ({ stateDir: join(root, "state"), quotaPath: join(root, "quota.json") });
const handle = (agent: string, alias: string, extra: Record<string, unknown>): AdapterHandle =>
  ({ agent, alias, version: "1", listSessions: async () => [], ...extra }) as unknown as AdapterHandle;

describe("collectLocalUsage", () => {
  test("getUsage result is stamped with host; requestSessions unioned; links and quota attached", async () => {
    const seen: unknown[] = [];
    const getUsage = (agent: string, ids: string[]) => (w: unknown) => {
      seen.push(w);
      return {
        events: [ev({ host: "", agent, sessionId: ids[0], input: 3 })],
        source: src("", `${agent}:main`, { raw: amt(1, 3), shipped: amt(1, 3) }),
        requestSessions: ids.map((i) => `${agent}|${i}`),
      };
    };
    ledger(join(root, "state"), "app-cc", [["s1", "C1", "111.1"]]);
    quotaFile(join(root, "quota.json"));
    const registry: AdapterRegistry = {
      adapters: [handle("claude", "main", { getUsage: getUsage("claude", ["s1", "s-old"]) }), handle("codex", "main", { getUsage: getUsage("codex", ["t1"]) })],
    };
    const p: UsagePayload = (await collect()).collectLocalUsage(registry, "main2", WINDOW, opts());
    expect(seen).toEqual([WINDOW, WINDOW]);
    expect(p.host).toBe("main2");
    expect(p.window).toEqual(WINDOW);
    expect(p.events.map((e) => e.host)).toEqual(["main2", "main2"]);
    expect(p.sources.map((s) => s.host)).toEqual(["main2", "main2"]);
    expect([...p.requestSessions].sort()).toEqual(["claude|s-old", "claude|s1", "codex|t1"]);
    expect(p.links).toEqual([["s1", "C1:111.1"]]);
    expect(p.ledgerFiles).toBe(1);
    expect(p.quota).toMatchObject({ host: "main2", capturedAt: QUOTA_AT });
  });

  test("no getUsage -> getSessionStats fallback; a throwing adapter becomes a failed source with zero amounts", async () => {
    const stats = () => [{ id: "g1", agent: "grok", alias: "g", project: "p", model: "m", started: IN, ended: IN, messages: 1, activeMs: 0,
      tokens: { total: 100, in: null, out: null, cacheRead: null, cacheWrite: null }, tools: null, mcp: null, skills: null }];
    const boom = () => {
      throw new Error("boom");
    };
    const registry: AdapterRegistry = {
      adapters: [handle("grok", "g", { getSessionStats: stats }), handle("pi", "pi", { getUsage: boom })],
    };
    const mod = await collect();
    const cap = captureStderr();
    let p: UsagePayload;
    try {
      p = mod.collectLocalUsage(registry, "main2", WINDOW, opts());
    } finally {
      cap.stop();
    }
    expect(p.events.map((e) => [e.sessionId, e.totalOnly, e.host])).toEqual([["g1", 100, "main2"]]);
    const bad = p.sources.find((s) => s.source === "pi:pi")!;
    expect(bad.host).toBe("main2");
    expect(bad.failed).toContain("boom");
    expectAmount(expect, bad.raw, amt(0, 0));
    expect(p.quota).toBeNull();
  });
});

describe("codex mirror, end to end (collectLocalUsage -> buildUsageReport)", () => {
  /** Host A has the rollout (one 35-token turn at `ts`), host B only the thread row (500 tokens, in window). */
  async function run(ts: string) {
    const extract = await load("usage/extract");
    const roll = codexRollout(join(root, "a", "roll.jsonl"), [{ ts, input: 30, cached: 0, output: 5, reasoning: 0 }]);
    const dbA = codexDb(join(root, "a", "state_5.sqlite"), [{ id: "t-mirror", tokens: 35, updated: IN_S, rollout: roll }]);
    const dbB = codexDb(join(root, "b", "state_5.sqlite"), [{ id: "t-mirror", tokens: 500, updated: IN_S }]);
    const { collectLocalUsage } = await collect();
    const registry = (db: string): AdapterRegistry => ({
      adapters: [handle("codex", "main", { getUsage: () => extract.extractCodexUsage(db, ctx("codex", "main", "")) })],
    });
    const payloads = [collectLocalUsage(registry(dbA), "main2", WINDOW, opts()), collectLocalUsage(registry(dbB), "main4", WINDOW, opts())];
    return (await load("usage/rollup")).buildUsageReport({
      payloads, offline: [], groupBy: ["host"], window: WINDOW, board: null, boardPath: "/b.json", prices: PRICES, generatedAt: IN,
    });
  }

  test("rollout on A, no rollout on B -> counted once, from the rollout", async () => {
    const cap = captureStderr();
    let r: any;
    try {
      r = await run(IN);
    } finally {
      cap.stop();
    }
    expect(r.totals.tokens.total).toBe(35);
    expect(r.totals.events).toBe(1);
    expect(r.reconcile.ok).toBe(true);
  });

  test("all of A's request events outside the window -> B's session copy removed as duplicate, total 0", async () => {
    const cap = captureStderr();
    let r: any;
    try {
      r = await run(OUT);
    } finally {
      cap.stop();
    }
    expect(r.totals.tokens.total).toBe(0);
    const a = r.reconcile.sources.find((s: any) => s.host === "main2");
    const b = r.reconcile.sources.find((s: any) => s.host === "main4");
    expectAmount(expect, a.outOfWindow, amt(1, 35));
    expectAmount(expect, b.duplicates, amt(1, 500));
    expectAmount(expect, b.kept, amt(0, 0));
    expect(r.reconcile.ok).toBe(true);
  });
});

describe("collectFleetUsage", () => {
  const host = (name: string, enabled = true) => ({ name, ssh: `bhd-${name}`, oas: `/x/${name}/oas`, enabled, timeout_s: 5 });
  const config = { agents: [], host_name: "main2", hosts: [host("main4"), host("old"), host("junk"), host("down"), host("off", false)] } as unknown as Config;

  test("pulls usage events over the runner; failure / non-JSON / throw -> offline, run continues", async () => {
    const calls: { name: string; args: string[] }[] = [];
    const remote = payload("main4", {
      events: [ev({ host: "main4", requestId: "m9", input: 9 })],
      sources: [src("main4", "claude:main", { raw: amt(2, 19), outOfWindow: amt(1, 10), shipped: amt(1, 9) })],
      requestSessions: ["claude|s1"],
    });
    const runRemote = async (h: { name: string }, args: string[]) => {
      calls.push({ name: h.name, args });
      if (h.name === "main4") return { exitCode: 0, stdout: JSON.stringify(remote), stderr: "" };
      if (h.name === "old") return { exitCode: 1, stdout: "", stderr: "Error: unknown command: usage\n" };
      if (h.name === "junk") return { exitCode: 0, stdout: "not json", stderr: "" };
      throw new Error("spawn failed");
    };
    const mod = await collect();
    const cap = captureStderr();
    let out: { payloads: UsagePayload[]; offline: { name: string; error: string }[] };
    try {
      out = await mod.collectFleetUsage(config, { adapters: [] }, WINDOW, { runRemote, ...opts() });
    } finally {
      cap.stop();
    }
    expect(calls.map((c) => c.name).sort()).toEqual(["down", "junk", "main4", "old"]);
    const args = calls[0].args;
    expect(args.slice(0, 1)).toEqual(["usage"]);
    expect(args).toContain("--local-only");
    expect(args[args.indexOf("--format") + 1]).toBe("events");
    expect(args[args.indexOf("--since") + 1]).toBe(WINDOW.since);
    expect(args[args.indexOf("--until") + 1]).toBe(WINDOW.until);

    expect(out.payloads.map((p) => p.host)).toEqual(["main2", "main4"]);
    expect(out.payloads[1].events.map((e: UsageEvent) => e.requestId)).toEqual(["m9"]);
    expectAmount(expect, out.payloads[1].sources[0].outOfWindow, amt(1, 10));
    expect(out.offline.map((o) => o.name).sort()).toEqual(["down", "junk", "old"]);
    expect(out.offline.find((o) => o.name === "old")!.error).toContain("unknown command");
  });

  test("src/stats/hosts.ts exports the shared ssh runner", async () => {
    expect(typeof (await load("stats/hosts")).defaultRunRemote).toBe("function");
  });
});

describe("adapter wiring", () => {
  test("registry passes getUsage through", async () => {
    const { createAdapterRegistry } = await load("core/registry");
    const result = { events: [], source: src("", "claude:x"), requestSessions: ["claude|z"] };
    const registry = createAdapterRegistry(
      { agents: [{ agent: "claude", alias: "x", enabled: true }] },
      { claude: () => ({ version: "1", listSessions: () => [], getUsage: () => result }) },
    );
    expect(registry.adapters[0].getUsage?.(WINDOW)).toEqual(result);
  });

  test("claude adapter implements getUsage over its store", async () => {
    const { createClaudeAdapter } = await load("adapters/claude");
    const dir = join(root, "projects");
    writeJsonl(join(dir, "p", "sess-c1.jsonl"), claudeStreamRecords());
    const adapter = createClaudeAdapter({ agent: "claude", alias: "x", enabled: true, path: dir }, {});
    expect(typeof adapter.getUsage).toBe("function");
    const r = adapter.getUsage(WINDOW);
    expect(r.source).toMatchObject({ host: "", source: "claude:x" });
    expectAmount(expect, r.source.shipped, amt(2, 1400)); // 1350 + 50
    expect(r.requestSessions).toEqual(["claude|sess-c1"]);
  });
});

describe("discoverClaudeStores", () => {
  const store = (dir: string) => mkdirSync(join(root, dir, "projects"), { recursive: true });
  const base = { agents: [{ agent: "opencode", alias: "default", enabled: true }] } as unknown as Config;
  const discover = async (config: Config) =>
    ((await collect()).discoverClaudeStores(root, config) as { agent: string; alias: string; enabled: boolean; path: string }[])
      .slice()
      .sort((a, b) => a.alias.localeCompare(b.alias));

  test("finds every ~/.claude*/projects that exists", async () => {
    [".claude", ".claude-2", ".claude-x"].forEach(store);
    mkdirSync(join(root, ".claude-empty"));
    const found = await discover(base);
    expect(found.map((s) => [s.alias, s.path])).toEqual([
      ["2", join(root, ".claude-2", "projects")],
      ["main", join(root, ".claude", "projects")],
      ["x", join(root, ".claude-x", "projects")],
    ]);
    expect(found.every((s) => s.agent === "claude" && s.enabled)).toBe(true);
  });

  test("a symlinked duplicate is counted once", async () => {
    store(".claude-x");
    mkdirSync(join(root, ".claude-link"));
    symlinkSync(join(root, ".claude-x", "projects"), join(root, ".claude-link", "projects"));
    const found = await discover(base);
    expect(found.length).toBe(1);
    expect(realpathSync(found[0].path)).toBe(join(root, ".claude-x", "projects"));
  });

  test("still runs when config lists claude:main; configured real paths are skipped", async () => {
    [".claude", ".claude-beet", ".claude-son"].forEach(store);
    mkdirSync(join(root, ".claude-alias"));
    symlinkSync(join(root, ".claude", "projects"), join(root, ".claude-alias", "projects"));
    const config = { agents: [{ agent: "claude", alias: "main", enabled: true, path: join(root, ".claude", "projects") }] } as unknown as Config;
    expect((await discover(config)).map((s) => s.alias)).toEqual(["beet", "son"]);
  });
});
