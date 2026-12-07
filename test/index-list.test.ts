import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { runListCommand, type ListService } from "../src/cli/list";
import type { Config } from "../src/config/types";
import { attachSnippets, SNIPPET_CAP } from "../src/core/snippet";
import { filterReplicaRows, replicaUnsupportedFlag } from "../src/core/index-sync";
import type { SessionMessage, SessionSummary } from "../src/core/types";
import { hostRow, runCLI, setupMultiHost, type MultiHostEnv } from "./helpers/run-cli";

// oas-index-sync RED T2 + T4 [U2] [G3] [G6] [G7].

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "oas-idx-list-"));
  cleanups.push(d);
  return d;
}

function row(id: string, updated_at: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    agent: "pi",
    alias: "pi",
    title: `title ${id}`,
    created_at: updated_at,
    updated_at,
    message_count: 1,
    storage: "jsonl",
    ...extra,
  } as SessionSummary;
}

function msgs(id: string): SessionMessage[] {
  return [
    { id: `${id}-u`, role: "user", created_at: "2026-03-01T00:00:00Z", parts: [{ type: "text", text: `user-text-${id}` }] },
    { id: `${id}-a`, role: "assistant", created_at: "2026-03-01T00:00:01Z", parts: [{ type: "text", text: `assistant-text-${id}` }] },
  ];
}

/** Counts keys of the on-disk cache without assuming its JSON shape: every key starts `agent:alias:id:`. */
function cacheKeyCount(path: string): number {
  return (readFileSync(path, "utf8").match(/"pi:pi:/g) ?? []).length;
}

function ts(i: number): string {
  return new Date(Date.UTC(2026, 2, 1, 0, 0, 0) + i * 60_000).toISOString();
}

describe("attachSnippets (T2) [U2] [G4]", () => {
  test("attaches a snippet built from loaded messages, returns rows in INPUT order", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const rows = [row("a", ts(1)), row("b", ts(3)), row("c", ts(2))];
    const out = await attachSnippets(rows, async (r) => msgs(r.id), cache);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c"]);
    for (const r of out) {
      expect(r.snippet).toContain(`user-text-${r.id}`);
      expect(r.snippet).toContain(`assistant-text-${r.id}`);
    }
  });

  test("second call does not call load for unchanged rows", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const rows = [row("a", ts(1)), row("b", ts(2))];
    let calls = 0;
    const load = async (r: SessionSummary) => {
      calls++;
      return msgs(r.id);
    };
    await attachSnippets(rows, load, cache);
    expect(calls).toBe(2);
    const again = await attachSnippets(rows, load, cache);
    expect(calls).toBe(2);
    expect(again.map((r) => r.snippet)).toEqual(msgs("a").length ? [again[0].snippet, again[1].snippet] : []);
    expect(again[0].snippet).toContain("user-text-a");
    // changed updated_at = new key = reload
    await attachSnippets([row("a", ts(9)), rows[1]], load, cache);
    expect(calls).toBe(3);
  });

  test("snippets.json drops keys of rows no longer listed and the old updated_at key after a row changed", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const load = async (r: SessionSummary) => msgs(r.id);
    await attachSnippets([row("a", ts(1)), row("b", ts(2)), row("c", ts(3))], load, cache);
    expect(cacheKeyCount(cache)).toBe(3);
    await attachSnippets([row("a", ts(7)), row("b", ts(2))], load, cache);
    const raw = readFileSync(cache, "utf8");
    expect(cacheKeyCount(cache)).toBe(2);
    expect(raw).not.toContain(`pi:pi:c:`);
    expect(raw).not.toContain(`pi:pi:a:${ts(1)}`);
    expect(raw).toContain(`pi:pi:a:${ts(7)}`);
  });

  test('load error for one row leaves snippet "" and the others intact', async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const out = await attachSnippets(
      [row("a", ts(1)), row("bad", ts(2)), row("c", ts(3))],
      async (r) => {
        if (r.id === "bad") throw new Error("boom");
        return msgs(r.id);
      },
      cache,
    );
    expect(out.find((r) => r.id === "bad")!.snippet).toBe("");
    expect(out.find((r) => r.id === "a")!.snippet).toContain("user-text-a");
    expect(out.find((r) => r.id === "c")!.snippet).toContain("user-text-c");
  });

  test("cap 3 over 10 new rows reads exactly 3, others get \"\", cache file holds 3", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const rows = Array.from({ length: 10 }, (_, i) => row(`r${i}`, ts(i)));
    let calls = 0;
    const out = await attachSnippets(rows, async (r) => { calls++; return msgs(r.id); }, cache, { cap: 3 });
    expect(calls).toBe(3);
    expect(out.length).toBe(10);
    expect(out.filter((r) => r.snippet !== "").length).toBe(3);
    expect(out.filter((r) => r.snippet === "").length).toBe(7);
    expect(cacheKeyCount(cache)).toBe(3);
  });

  test("cap 3 reads the 3 rows with the newest updated_at first (input in random order)", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const order = [4, 9, 0, 7, 2, 8, 1, 6, 3, 5];
    const rows = order.map((i) => row(`r${i}`, ts(i)));
    const loaded: string[] = [];
    await attachSnippets(rows, async (r) => { loaded.push(r.id); return msgs(r.id); }, cache, { cap: 3 });
    expect(loaded.sort()).toEqual(["r7", "r8", "r9"]);
  });

  test("default cap is SNIPPET_CAP = 200 new reads per call", async () => {
    expect(SNIPPET_CAP).toBe(200);
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const rows = Array.from({ length: 230 }, (_, i) => row(`r${i}`, ts(i)));
    let calls = 0;
    await attachSnippets(rows, async (r) => { calls++; return msgs(r.id); }, cache);
    expect(calls).toBe(200);
  });

  test("cache is saved after each batch (stuck after batch 1 leaves batch 1 on disk)", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const rows = Array.from({ length: 10 }, (_, i) => row(`r${i}`, ts(i)));
    let calls = 0;
    // rows 1-8 (batch 1) resolve; the 9th load (batch 2) never resolves = simulated kill
    void attachSnippets(
      rows,
      (r) => {
        calls++;
        return calls > 8 ? new Promise<SessionMessage[]>(() => {}) : Promise.resolve(msgs(r.id));
      },
      cache,
    ).catch(() => {});
    const deadline = Date.now() + 2000;
    while (calls < 9 && Date.now() < deadline) await Bun.sleep(20);
    await Bun.sleep(100);
    expect(calls).toBeGreaterThanOrEqual(9);
    expect(existsSync(cache)).toBe(true);
    expect(cacheKeyCount(cache)).toBe(8);
  });

  test("snippets.json mode 0600, dir 0700, no temp file left", async () => {
    const dir = tmp();
    const cacheDir = join(dir, "fresh", "oas");
    const cache = join(cacheDir, "snippets.json");
    await attachSnippets([row("a", ts(1)), row("b", ts(2))], async (r) => msgs(r.id), cache);
    expect(statSync(cache).mode & 0o777).toBe(0o600);
    expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
    expect(readdirSync(cacheDir)).toEqual(["snippets.json"]);
  });

  test("two concurrent attachSnippets calls leave valid JSON", async () => {
    const dir = tmp();
    const cache = join(dir, "snippets.json");
    const mk = (p: string) => Array.from({ length: 20 }, (_, i) => row(`${p}${i}`, ts(i)));
    const slow = (r: SessionSummary) => new Promise<SessionMessage[]>((res) => setTimeout(() => res(msgs(r.id)), 5));
    await Promise.all([attachSnippets(mk("x"), slow, cache), attachSnippets(mk("y"), slow, cache)]);
    expect(() => JSON.parse(readFileSync(cache, "utf8"))).not.toThrow();
    expect(readdirSync(dir).filter((f) => f.includes("tmp"))).toEqual([]);
  });
});

describe("runListCommand decorate (T2) [R5-F1]", () => {
  const config: Config = { agents: [{ agent: "pi", alias: "pi", enabled: true } as never] };
  const list: ListService = async () => ({ sessions: [row("a", ts(1)), row("b", ts(2))], errors: [] });

  test("calls decorate once on the final rows and prints decorated snippets in JSON; no decorate = no snippet key", async () => {
    let calls = 0;
    let seen: string[] = [];
    const result = await runListCommand({
      config,
      list,
      format: "json",
      decorate: async (rows) => {
        calls++;
        seen = rows.map((r) => r.id);
        return rows.map((r) => ({ ...r, snippet: `snip-${r.id}` }));
      },
    });
    expect(result.exitCode).toBe(0);
    expect(calls).toBe(1);
    expect(seen.sort()).toEqual(["a", "b"]);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.map((r: { snippet: string }) => r.snippet).sort()).toEqual(["snip-a", "snip-b"]);

    const plain = await runListCommand({ config, list, format: "json" });
    expect(plain.exitCode).toBe(0);
    expect(JSON.parse(plain.stdout).every((r: Record<string, unknown>) => !("snippet" in r))).toBe(true);
  });

  test("decorate runs AFTER the roots/sub filters (only the surviving rows reach it)", async () => {
    const withChild: ListService = async () => ({
      sessions: [row("root", ts(1)), row("child", ts(2), { parentSessionId: "root" } as never)],
      errors: [],
    });
    let seen: string[] = [];
    await runListCommand({
      config,
      list: withChild,
      format: "json",
      rootsOnly: true,
      decorate: async (rows) => {
        seen = rows.map((r) => r.id);
        return rows;
      },
    });
    expect(seen).toEqual(["root"]);
  });
});

describe("oas session list --with-snippet (bin) [U2] [G2] [G4]", () => {
  let fx: MultiHostEnv | undefined;
  afterEach(() => {
    if (fx) rmSync(fx.work, { recursive: true, force: true });
    fx = undefined;
  });
  const GHP = "ghp_" + "Zy9X8w7V6u5T".repeat(3);

  function local(): MultiHostEnv {
    fx = setupMultiHost({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z", title: "needle-alpha question" }], withHosts: false });
    appendFileSync(
      join(fx.work, "sessions", "loc-1", "e.jsonl"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-03T00:00:05.000Z",
        message: { role: "assistant", content: [{ type: "text", text: `reply-omega with key ${GHP} inside` }] },
      }) + "\n",
    );
    return fx;
  }
  const run = (f: MultiHostEnv, args: string[]) => runCLI(args, 20000, { cwd: f.work, env: f.env });

  test("adds snippet (user text + last assistant text, secret redacted) to JSON rows; snippets.json 0600", async () => {
    const f = local();
    const r = await run(f, ["session", "list", "--with-snippet", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout);
    expect(rows.length).toBe(1);
    expect(rows[0].snippet).toContain("needle-alpha");
    expect(rows[0].snippet).toContain("reply-omega");
    expect(r.stdout).not.toContain(GHP);
    const cache = join(f.env.XDG_CACHE_HOME, "oas", "snippets.json");
    expect(existsSync(cache)).toBe(true);
    expect(statSync(cache).mode & 0o777).toBe(0o600);
    expect(readFileSync(cache, "utf8")).not.toContain(GHP);
  });

  test("without the flag rows have no snippet field", async () => {
    const f = local();
    const withFlag = await run(f, ["session", "list", "--with-snippet", "--format", "json", "--limit", "0"]);
    expect("snippet" in JSON.parse(withFlag.stdout)[0]).toBe(true);
    const without = await run(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect(without.exitCode).toBe(0);
    expect("snippet" in JSON.parse(without.stdout)[0]).toBe(false);
  });

  test("with hosts configured, --local-only --with-snippet (the remote call shape) makes 0 ssh calls and returns snippets", async () => {
    const f = local();
    // same local store, now with hosts configured
    const g = setupMultiHost({ local: [{ id: "loc-2", ts: "2026-03-03T00:00:00.000Z", title: "needle-beta" }] });
    try {
      const r = await runCLI(["session", "list", "--format", "json", "--limit", "0", "--local-only", "--with-snippet"], 20000, { cwd: g.work, env: g.env });
      expect(r.exitCode).toBe(0);
      const rows = JSON.parse(r.stdout);
      expect(rows[0].snippet).toContain("needle-beta");
      expect(existsSync(g.sshLog)).toBe(false);
    } finally {
      rmSync(g.work, { recursive: true, force: true });
    }
    void f;
  });
});

describe("filterReplicaRows / replicaUnsupportedFlag (T4 pure) [C8] [C14] [C15]", () => {
  const rows = [
    row("r1", "2026-03-01T00:00:00Z", { title: "Alpha (beta) [x]", snippet: "needle in snippet" }),
    row("r2", "2026-03-02T00:00:00Z", { title: "no snippet row" }),
    row("r3", "2026-03-03T00:00:00Z", { title: "other", agent: "codex", alias: "work", snippet: "" }),
  ];

  test("q/text: case-insensitive substring over id, title, agent, alias, snippet; order preserved", () => {
    expect(filterReplicaRows(rows, { text: "NEEDLE" }).map((r) => r.id)).toEqual(["r1"]);
    expect(filterReplicaRows(rows, { q: "NO SNIPPET" }).map((r) => r.id)).toEqual(["r2"]);
    expect(filterReplicaRows(rows, { q: "codex" }).map((r) => r.id)).toEqual(["r3"]);
    expect(filterReplicaRows(rows, { q: "r2" }).map((r) => r.id)).toEqual(["r2"]);
    expect(filterReplicaRows(rows, {}).map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(filterReplicaRows(rows, { q: "other", text: "other" }).map((r) => r.id)).toEqual(["r3"]);
    expect(filterReplicaRows(rows, { q: "other", text: "needle" })).toEqual([]);
  });

  test("regex chars are literal and never throw; rows without snippet still match on title", () => {
    expect(filterReplicaRows(rows, { text: "(beta) [x]" }).map((r) => r.id)).toEqual(["r1"]);
    for (const q of [".*", "(", "[", "\\", "a|b", "$^", "+?"]) {
      expect(() => filterReplicaRows(rows, { text: q })).not.toThrow();
    }
    expect(filterReplicaRows(rows, { text: ".*" })).toEqual([]);
    expect(filterReplicaRows(rows, { text: "snippet row" }).map((r) => r.id)).toEqual(["r2"]);
  });

  test("agent / alias exact; sinceMs/untilMs inclusive on updated_at", () => {
    expect(filterReplicaRows(rows, { agent: "codex" }).map((r) => r.id)).toEqual(["r3"]);
    expect(filterReplicaRows(rows, { agent: "cod" })).toEqual([]);
    expect(filterReplicaRows(rows, { alias: "work" }).map((r) => r.id)).toEqual(["r3"]);
    const t2 = Date.parse("2026-03-02T00:00:00Z");
    expect(filterReplicaRows(rows, { sinceMs: t2 }).map((r) => r.id)).toEqual(["r2", "r3"]);
    expect(filterReplicaRows(rows, { untilMs: t2 }).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(filterReplicaRows(rows, { sinceMs: t2, untilMs: t2 }).map((r) => r.id)).toEqual(["r2"]);
  });

  test("replicaUnsupportedFlag returns the first present flag as --name, else null", () => {
    expect(replicaUnsupportedFlag({})).toBeNull();
    expect(replicaUnsupportedFlag({ "roots-only": true })).toBe("--roots-only");
    expect(replicaUnsupportedFlag({ "sub-only": true })).toBe("--sub-only");
    expect(replicaUnsupportedFlag({ "children-of": "abc" })).toBe("--children-of");
    expect(replicaUnsupportedFlag({ "sub-only": true, "roots-only": true })).toBe("--roots-only");
    expect(replicaUnsupportedFlag({ "roots-only": false, "sub-only": undefined })).toBeNull();
    expect(replicaUnsupportedFlag({ limit: 5, format: "json" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// T4 bin level: list/search read the replica (zero ssh); --fresh keeps v1.
// ---------------------------------------------------------------------------
describe("oas session list/search from the replica (bin) [U2] [G6] [G7]", () => {
  let fx: MultiHostEnv | undefined;
  afterEach(() => {
    if (fx) rmSync(fx.work, { recursive: true, force: true });
    fx = undefined;
  });

  const HOUR = 3600_000;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

  function make(localRows: Array<{ id: string; ts: string; title?: string }> = [{ id: "loc-1", ts: iso(10 * HOUR), title: "local one" }]): MultiHostEnv {
    fx = setupMultiHost({ local: localRows });
    fx.setRemote([hostRow("fresh-1", iso(1 * HOUR)), hostRow("fresh-2", iso(2 * HOUR))]);
    return fx;
  }
  function replicaPath(f: MultiHostEnv): string {
    return join(f.env.XDG_CACHE_HOME, "oas", "index", "main2.json");
  }
  function writeReplica(f: MultiHostEnv, rows: unknown[], syncTs: string): void {
    mkdirSync(join(f.env.XDG_CACHE_HOME, "oas", "index"), { recursive: true });
    writeFileSync(replicaPath(f), JSON.stringify({ ts: syncTs, rows: rows.map((r) => ({ ...(r as object), host: "main2" })) }));
  }
  const oas = (f: MultiHostEnv, args: string[], extra: Record<string, string> = {}) =>
    runCLI(args, 20000, { cwd: f.work, env: { ...f.env, ...extra } });
  function sshCalls(f: MultiHostEnv): number {
    if (!existsSync(f.sshLog)) return 0;
    return readFileSync(f.sshLog, "utf8").split("--END--\n").filter((c) => c.trim()).length;
  }

  test("default list makes 0 ssh calls, includes replica rows tagged host + synced_at, newest first [D3]", async () => {
    const f = make();
    const syncTs = iso(3 * HOUR + 30_000);
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR)), hostRow("rep-2", iso(20 * HOUR))], syncTs);
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string; synced_at?: string }>;
    expect(rows.map((x) => `${x.host}:${x.id}`)).toEqual(["main2:rep-1", "main4:loc-1", "main2:rep-2"]);
    expect(rows.filter((x) => x.host === "main2").every((x) => x.synced_at === syncTs)).toBe(true);
    expect(rows.find((x) => x.host === "main4")!.synced_at).toBeUndefined();
    expect(sshCalls(f)).toBe(0);
    // control: --fresh is the live path and spawns ssh, so the zero above is not vacuous
    const live = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    expect(JSON.parse(live.stdout).some((x: { id: string }) => x.id === "fresh-1")).toBe(true);
    expect(sshCalls(f)).toBe(1);
  });

  test('text row ends "(synced 3h ago)"; local row has no suffix [D4]', async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(3 * HOUR + 30_000));
    const t = await oas(f, ["session", "list", "--limit", "0"]);
    expect(t.exitCode).toBe(0);
    const line = t.stdout.split("\n").find((l) => l.includes("rep-1"));
    expect(line?.startsWith("[main2] ")).toBe(true);
    expect(line?.endsWith("(synced 3h ago)")).toBe(true);
    expect(t.stdout.split("\n").find((l) => l.includes("loc-1"))).not.toContain("synced");
    expect(sshCalls(f)).toBe(0);
  });

  test("replica older than 1 day shows days, not a live look [C11]", async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(49 * HOUR));
    const t = await oas(f, ["session", "list", "--limit", "0"]);
    expect(t.stdout.split("\n").find((l) => l.includes("rep-1"))?.endsWith("(synced 2d ago)")).toBe(true);
  });

  test("search --text matches a snippet-only word, text and json (row carries its snippet) [D4]", async () => {
    const f = make([{ id: "loc-1", ts: iso(10 * HOUR), title: "unrelated local" }]);
    writeReplica(f, [
      hostRow("rep-hit", iso(2 * HOUR), { snippet: "we talked about zebrafish-needle today" }),
      hostRow("rep-miss", iso(3 * HOUR), { snippet: "nothing relevant" }),
    ], iso(1 * HOUR));
    const j = await oas(f, ["session", "search", "--text", "zebrafish-needle", "--format", "json"]);
    expect(j.exitCode).toBe(0);
    const rows = JSON.parse(j.stdout) as Array<{ id: string; snippet?: string; host: string }>;
    expect(rows.map((x) => x.id)).toEqual(["rep-hit"]);
    expect(rows[0].snippet).toContain("zebrafish-needle");
    expect(rows[0].host).toBe("main2");
    const t = await oas(f, ["session", "search", "--text", "zebrafish-needle"]);
    expect(t.stdout).toContain("rep-hit");
    expect(t.stdout).not.toContain("rep-miss");
    expect(t.stdout.split("\n").find((l) => l.includes("rep-hit"))).toContain("(synced 1h ago)");
    expect(sshCalls(f)).toBe(0);
  });

  test("regex/shell chars in the query do not throw; rows without snippet still match on title [C8]", async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(2 * HOUR), { title: "weird (title) [x]" }), hostRow("rep-2", iso(3 * HOUR), { snippet: "" })], iso(1 * HOUR));
    for (const q of ["a.*(", "[", "$(touch x)", "\\"]) {
      const r = await oas(f, ["session", "search", "--text", q, "--format", "json"]);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
      expect(Array.isArray(JSON.parse(r.stdout))).toBe(true);
    }
    const hit = await oas(f, ["session", "search", "--text", "(title) [x]", "--format", "json"]);
    expect(JSON.parse(hit.stdout).map((x: { id: string }) => x.id)).toEqual(["rep-1"]);
  });

  test('never-synced host: local rows + stderr "host main2: not synced yet, run oas sync", exit 0 [C4]', async () => {
    const f = make();
    expect(existsSync(replicaPath(f))).toBe(false);
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("host main2: not synced yet, run oas sync");
    const rows = JSON.parse(r.stdout);
    expect(rows.map((x: { id: string }) => x.id)).toEqual(["loc-1"]);
    expect(sshCalls(f)).toBe(0);
  });

  test("--host main2 returns only main2 rows, no local rows [C12]", async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(1 * HOUR));
    const r = await oas(f, ["session", "list", "--host", "main2", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).map((x: { host: string; id: string }) => `${x.host}:${x.id}`)).toEqual(["main2:rep-1"]);
    expect(sshCalls(f)).toBe(0);
  });

  test("--local-only and OAS_NO_HOSTS=1 give no replica rows and no ssh [C10]", async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(1 * HOUR));
    // control: the replica rows are visible by default
    const ctl = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    expect(JSON.parse(ctl.stdout).some((x: { id: string }) => x.id === "rep-1")).toBe(true);
    const lo = await oas(f, ["session", "list", "--format", "json", "--limit", "0", "--local-only"]);
    expect(JSON.parse(lo.stdout).some((x: { id: string }) => x.id === "rep-1")).toBe(false);
    const nh = await oas(f, ["session", "list", "--format", "json", "--limit", "0"], { OAS_NO_HOSTS: "1" });
    expect(JSON.parse(nh.stdout).some((x: { id: string }) => x.id === "rep-1")).toBe(false);
    expect(sshCalls(f)).toBe(0);
  });

  test("--limit applied after merge, sorted updated_at desc [C11]", async () => {
    const f = make([
      { id: "l1", ts: iso(1 * HOUR) },
      { id: "l2", ts: iso(6 * HOUR) },
    ]);
    writeReplica(f, [hostRow("r1", iso(2 * HOUR)), hostRow("r2", iso(4 * HOUR)), hostRow("r3", iso(8 * HOUR))], iso(1 * HOUR));
    const r = await oas(f, ["session", "list", "--format", "json", "--limit", "3"]);
    expect(JSON.parse(r.stdout).map((x: { id: string }) => x.id)).toEqual(["l1", "r1", "r2"]);
  });

  test("--last 1d keeps only rows updated in the last day [D12] [C14]", async () => {
    const f = make();
    writeReplica(f, [hostRow("new", iso(2 * HOUR)), hostRow("old", iso(3 * 24 * HOUR))], iso(1 * HOUR));
    const r = await oas(f, ["session", "list", "--host", "main2", "--last", "1d", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).map((x: { id: string }) => x.id)).toEqual(["new"]);
    expect(sshCalls(f)).toBe(0);
  });

  test("--since/--until window filters replica rows by updated_at [C14]", async () => {
    const f = make();
    writeReplica(f, [
      hostRow("a", "2026-03-01T00:00:00.000Z"),
      hostRow("b", "2026-03-05T00:00:00.000Z"),
      hostRow("c", "2026-03-09T00:00:00.000Z"),
    ], iso(1 * HOUR));
    const r = await oas(f, ["session", "list", "--host", "main2", "--since", "2026-03-03T00:00:00Z", "--until", "2026-03-07T00:00:00Z", "--format", "json", "--limit", "0"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).map((x: { id: string }) => x.id)).toEqual(["b"]);
  });

  test('--roots-only / --sub-only / --children-of exit 1 with "<flag> needs live data, add --fresh" and empty stdout [D12] [C15]', async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(1 * HOUR));
    const cases: Array<[string[], string]> = [
      [["--roots-only"], "--roots-only needs live data, add --fresh"],
      [["--sub-only"], "--sub-only needs live data, add --fresh"],
      [["--children-of", "abc"], "--children-of needs live data, add --fresh"],
    ];
    for (const [flags, msg] of cases) {
      const r = await oas(f, ["session", "list", ...flags, "--format", "json"]);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(msg);
      expect(r.stdout).toBe("");
    }
    expect(sshCalls(f)).toBe(0);
  });

  test("the three rejected flags still work with --fresh [G6]", async () => {
    const f = make();
    for (const flags of [["--roots-only"], ["--sub-only"], ["--children-of", "abc"]]) {
      const r = await oas(f, ["session", "list", "--fresh", ...flags, "--format", "json", "--limit", "0"]);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).not.toContain("needs live data");
    }
    expect(sshCalls(f)).toBeGreaterThanOrEqual(3);
  });

  test("--fresh --limit 5 ssh-pulls and leaves the replica file byte-identical; plain list still has every replica row [G7] [C2]", async () => {
    const f = make();
    const repRows = Array.from({ length: 8 }, (_, i) => hostRow(`rep-${i}`, iso((i + 2) * HOUR)));
    writeReplica(f, repRows, iso(1 * HOUR));
    const before = readFileSync(replicaPath(f), "utf8");
    const live = await oas(f, ["session", "list", "--fresh", "--limit", "5", "--format", "json"]);
    expect(live.exitCode).toBe(0);
    expect(sshCalls(f)).toBe(1);
    expect(readFileSync(replicaPath(f), "utf8")).toBe(before);
    const plain = await oas(f, ["session", "list", "--format", "json", "--limit", "0"]);
    const ids = JSON.parse(plain.stdout).map((x: { id: string }) => x.id);
    for (let i = 0; i < 8; i++) expect(ids).toContain(`rep-${i}`);
    expect(sshCalls(f)).toBe(1);
  });

  test("--fresh with an offline host = v1 stale-cache output, no synced_at [C13] [G6]", async () => {
    const f = make();
    writeReplica(f, [hostRow("rep-1", iso(5 * HOUR))], iso(1 * HOUR));
    await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"]);
    const r = await oas(f, ["session", "list", "--fresh", "--format", "json", "--limit", "0"], { FAKE_SSH_MODE_bhd_main2: "down" });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toMatch(/^host main2: unreachable, showing cache from \S+$/m);
    const rows = JSON.parse(r.stdout) as Array<{ id: string; host: string; stale?: boolean; synced_at?: string }>;
    const remote = rows.filter((x) => x.host === "main2");
    expect(remote.map((x) => x.id).sort()).toEqual(["fresh-1", "fresh-2"]);
    expect(remote.every((x) => x.stale === true && x.synced_at === undefined)).toBe(true);
  });
});
