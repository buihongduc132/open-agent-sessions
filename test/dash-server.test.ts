import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { startDash } from "../src/dash/server";
import { searchToStatsOpts, statsQueryToSearch } from "../src/dash/api";
import type { CollectResult, SessionStats, StatsQuery } from "../src/stats/types";

const SECRET_TITLE = "SECRET-TITLE-TEXT-55cc";

function row(id: string, agent: string, tokens: number | null): SessionStats {
  return {
    id,
    host: "main4",
    agent: agent as never,
    alias: "main",
    project: "proj",
    model: "m",
    started: "2026-12-07T00:00:00.000Z",
    ended: "2026-12-07T01:00:00.000Z",
    messages: 2,
    activeMs: 60_000,
    tokens: tokens === null ? null : { total: tokens, in: tokens, out: 0, cacheRead: null, cacheWrite: null },
    tools: { Bash: 1 },
    mcp: null,
    skills: null,
  };
}

const RESULT: CollectResult = {
  rows: [row("a", "claude", 100), row("b", "claude", 50), row("c", "pi", null)],
  hosts: [{ name: "main4", state: "live", savedAt: new Date().toISOString() }],
  coverage: { main4: { "claude:main": 2, "pi:pi": 1 } },
};

let handle: ReturnType<typeof startDash> | null = null;
beforeEach(() => {
  handle = null;
});
afterEach(() => {
  handle?.stop();
});

function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (out.push(k), keysDeep(x, out));
  return out;
}

async function boot(loadRows: () => Promise<CollectResult>, refreshMs = 300_000) {
  handle = startDash({ port: 0, host: "127.0.0.1", loadRows, refreshMs, sha: "abc1234", now: () => new Date() });
  await Bun.sleep(100);
  return `http://127.0.0.1:${handle.port}`;
}

describe("startDash routes (T9)", () => {
  test("two sequential /api/stats calls trigger loadRows once (G6)", async () => {
    let calls = 0;
    const base = await boot(async () => (calls++, RESULT));
    await fetch(`${base}/api/stats`);
    await Bun.sleep(50);
    const r1 = await fetch(`${base}/api/stats?groupBy=agent&metric=sessions`);
    const r2 = await fetch(`${base}/api/stats?groupBy=agent&metric=sessions`);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(calls).toBe(1);
  });

  test("/api/stats aggregates cached rows: StatsApiResponse shape", async () => {
    const base = await boot(async () => RESULT);
    await Bun.sleep(150);
    const body = await (await fetch(`${base}/api/stats?groupBy=agent&metric=sessions,tokens`)).json();
    const claude = body.result.groups.find((g: { key: { agent?: string } }) => g.key.agent === "claude");
    expect(claude.cells.sessions.value).toBe(2);
    expect(claude.cells.tokens.value).toBe(150);
    const pi = body.result.groups.find((g: { key: { agent?: string } }) => g.key.agent === "pi");
    expect(pi.cells.tokens).toEqual({ value: null, partial: false });
    expect(body.hosts[0].name).toBe("main4");
    expect(body.hosts[0].chip).toContain("main4");
    expect(Array.isArray(body.quota)).toBe(true);
    expect(new Date(body.generatedAt).toISOString()).toBe(body.generatedAt);
  });

  test("a loadRows that never resolves still answers /api/stats in < 1 s (G7)", async () => {
    const base = await boot(() => new Promise<CollectResult>(() => {}));
    const t0 = Date.now();
    const res = await fetch(`${base}/api/stats`);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.status).toBe(200);
  });

  test("response JSON has no title key anywhere (G8)", async () => {
    const poisoned = {
      ...RESULT,
      rows: RESULT.rows.map((r) => ({ ...r, title: SECRET_TITLE })),
    } as unknown as CollectResult;
    const base = await boot(async () => poisoned);
    await Bun.sleep(150);
    const text = await (await fetch(`${base}/api/stats`)).text();
    expect(keysDeep(JSON.parse(text))).not.toContain("title");
    expect(text).not.toContain(SECRET_TITLE);
  });

  test("/healthz returns the injected sha and ok (G11)", async () => {
    const base = await boot(async () => RESULT);
    const body = await (await fetch(`${base}/healthz`)).json();
    expect(body.sha).toBe("abc1234");
    expect(body.ok).toBe(true);
    expect("refreshedAt" in body).toBe(true);
  });

  test("?groupBy=a,b,c gives 400 with {error} naming the token", async () => {
    const base = await boot(async () => RESULT);
    const res = await fetch(`${base}/api/stats?groupBy=a,b,c`);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error).toContain("a,b,c");
  });

  test("unknown metric gives 400 naming it", async () => {
    const base = await boot(async () => RESULT);
    const res = await fetch(`${base}/api/stats?metric=fuel`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("fuel");
  });

  test("unknown route gives 404", async () => {
    const base = await boot(async () => RESULT);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  test("a failing refresh keeps serving and healthz stays reachable", async () => {
    const base = await boot(async () => {
      throw new Error("scan failed");
    });
    await Bun.sleep(150);
    expect((await fetch(`${base}/api/stats`)).status).toBe(200);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});

describe("query codec (C2, item 26)", () => {
  const q: StatsQuery = {
    groupBy: ["agent", "model"],
    metrics: ["sessions", "tokens"],
    where: { agent: ["claude", "pi"] },
    min: { tokens: 1000 },
  };

  test("statsQueryToSearch emits groupBy, metric, where, min", () => {
    const s = statsQueryToSearch(q);
    expect(s.get("groupBy")).toBe("agent,model");
    expect(s.get("metric")).toBe("sessions,tokens");
    expect(s.get("where")).toBe("agent=claude,pi");
    expect(s.get("min")).toBe("tokens=1000");
  });

  test("empty parts are omitted", () => {
    const s = statsQueryToSearch({ groupBy: ["agent"], metrics: ["sessions"], where: {}, min: {} });
    expect(s.has("where")).toBe(false);
    expect(s.has("min")).toBe(false);
  });

  test("searchToStatsOpts maps groupBy to group-by and is a pure key mapping", () => {
    const opts = searchToStatsOpts(new URLSearchParams("groupBy=agent,model&metric=tokens&where=agent=pi&min=tokens=5"));
    expect(opts).toEqual({ "group-by": "agent,model", metric: "tokens", where: "agent=pi", min: "tokens=5" });
  });
});
