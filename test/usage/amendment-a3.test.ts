/**
 * RED: plan Amendment A3 (A3.1 - A3.4): hermes configured path + profile store discovery.
 * Everything that builds a hermes adapter runs in a child process with HOME = a temp dir: Bun's os.homedir()
 * is fixed at process start, so this is the only way the default store never resolves to the real ~/.hermes.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../src/config/types";
import type { UsagePayload } from "../../src/usage/types";
import { IN, IN_S, PRICES, WINDOW, amt, expectAmount, hermesDb, load, tmp, writeText, type HermesRow } from "./fixtures";

let root: string;
let home: string;
let done: () => void;
beforeEach(() => {
  ({ root, done } = tmp());
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
});
afterEach(() => done());

const SRC = join(import.meta.dir, "..", "..", "src");
const mainDb = () => join(home, ".hermes", "state.db");
const profileDb = (name: string) => join(home, ".hermes", "profiles", name, "state.db");

/** input + output tokens, session ending inside WINDOW. */
const row = (id: string, input: number, output: number): HermesRow => ({ id, started: IN_S, input, output });

/** hermesDb + the `messages` table that createHermesAdapter requires. */
function store(path: string, rows: HermesRow[]): string {
  hermesDb(path, rows);
  const db = new Database(path);
  db.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_name TEXT, timestamp REAL)");
  db.close();
  return path;
}

/** Run `body` (an async module body that `return`s a JSON value) in a child whose HOME is the temp home. */
function child<T>(body: string): T {
  const script = `const out = await (async () => {${body}})(); process.stdout.write(JSON.stringify(out));`;
  const p = Bun.spawnSync([process.execPath, "-e", script], {
    cwd: root,
    env: { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, ".cache"), OAS_NO_HOSTS: "1" },
  });
  if (p.exitCode !== 0) throw new Error(`child exit ${p.exitCode}: ${p.stderr.toString()}`);
  return JSON.parse(p.stdout.toString()) as T;
}

interface Run {
  agents: { agent: string; alias: string; enabled: boolean; path?: string }[];
  payload: UsagePayload;
}

/** loadUsageRuntime(cwd, temp home) -> collectLocalUsage, with `agents` as the cwd config. */
function runUsage(agents: Record<string, unknown>[]): Run {
  const cwd = join(root, "cwd");
  // JSON is valid YAML
  writeText(join(cwd, "oas.config.yaml"), JSON.stringify({ agents }));
  const args = JSON.stringify({
    cwd,
    home,
    bundled: join(root, "no-bundled.yaml"),
    window: WINDOW,
    opts: { stateDir: join(root, "state"), quotaPath: join(root, "no-quota.json") },
  });
  return child<Run>(`
    const a = ${args};
    const { loadUsageRuntime, collectLocalUsage } = await import(${JSON.stringify(join(SRC, "usage", "collect.ts"))});
    const { config, registry } = loadUsageRuntime(a.cwd, a.home, a.bundled);
    return { agents: config.agents, payload: collectLocalUsage(registry, "main2", a.window, a.opts) };
  `);
}

const pathless = { agent: "hermes", alias: "hermes", enabled: true };

const report = async (payload: UsagePayload): Promise<any> =>
  (await load("usage/rollup")).buildUsageReport({
    payloads: [payload], offline: [], groupBy: ["host"], window: WINDOW, board: null, boardPath: "/b.json", prices: PRICES, generatedAt: IN,
  });

const sessions = (p: { events: { sessionId: string }[] }) => p.events.map((e) => e.sessionId).sort();

// ------------------------------------------------------------------ A3.1
describe("A3.1 hermes factory honours the configured path", () => {
  /** getUsage of the adapter built by createAllAgentFactories for a hermes entry with `path`. */
  function usage(path?: string): any {
    const entry = JSON.stringify({ ...pathless, ...(path === undefined ? {} : { path }) });
    return child(`
      const { createAllAgentFactories } = await import(${JSON.stringify(join(SRC, "core", "agent-factories.ts"))});
      return createAllAgentFactories(${JSON.stringify(root)}).hermes(${entry}).getUsage(${JSON.stringify(WINDOW)});
    `);
  }

  test("entry with `path` reads that state.db; entry without `path` still reads ~/.hermes/state.db", () => {
    store(mainDb(), [row("s-default", 1, 2)]);
    const alt = store(join(root, "alt", "state.db"), [row("s-alt", 100, 50)]);
    const got = usage(alt);
    expect(got.source.failed).toBeNull();
    expect(sessions(got)).toEqual(["s-alt"]);
    expectAmount(expect, got.source.shipped, amt(1, 150));
    expect(sessions(usage())).toEqual(["s-default"]);
  });

  test("a leading `~/` in `path` is expanded to home", () => {
    store(mainDb(), [row("s-default", 1, 2)]);
    store(join(home, "elsewhere", "state.db"), [row("s-tilde", 10, 5)]);
    const got = usage("~/elsewhere/state.db");
    expect(got.source.failed).toBeNull();
    expect(sessions(got)).toEqual(["s-tilde"]);
  });
});

// ------------------------------------------------------------------ A3.2
describe("A3.2 discoverHermesStores", () => {
  const config = (...agents: Record<string, unknown>[]) => ({ agents }) as unknown as Config;
  const entry = (name: string) => ({ agent: "hermes", alias: `hermes-${name}`, enabled: true, path: profileDb(name) });
  const file = (path: string) => writeText(path, "");

  async function discover(cfg: Config): Promise<{ agent: string; alias: string; enabled: boolean; path: string }[]> {
    const { discoverHermesStores } = await load("usage/collect");
    return [...discoverHermesStores(home, cfg)];
  }

  /** profiles b and a hold a state.db, c does not. */
  function profiles(): void {
    file(profileDb("b"));
    file(profileDb("a"));
    mkdirSync(join(home, ".hermes", "profiles", "c"), { recursive: true });
  }

  test("every profile with a state.db, sorted by name; a configured pathless entry suppresses none of them", async () => {
    file(mainDb());
    profiles();
    expect(await discover(config(pathless))).toEqual([entry("a"), entry("b")]);
    expect(await discover(config())).toEqual([entry("a"), entry("b")]);
  });

  test("a configured path that is profile a's db suppresses a", async () => {
    profiles();
    expect(await discover(config({ ...pathless, path: profileDb("a") }))).toEqual([entry("b")]);
  });

  test("real paths: a symlinked duplicate counts once; a link to the main db is skipped only when pathless is configured", async () => {
    file(mainDb());
    file(profileDb("a"));
    mkdirSync(join(home, ".hermes", "profiles", "dup"), { recursive: true });
    symlinkSync(profileDb("a"), profileDb("dup"));
    mkdirSync(join(home, ".hermes", "profiles", "main-link"), { recursive: true });
    symlinkSync(mainDb(), profileDb("main-link"));
    expect(await discover(config(pathless))).toEqual([entry("a")]);
    expect(await discover(config())).toEqual([entry("a"), entry("main-link")]);
  });

  test("no ~/.hermes/profiles -> empty", async () => {
    expect(await discover(config(pathless))).toEqual([]);
  });

  test("loadUsageRuntime appends the profiles (alias clash -> -store) and their adapters read them", () => {
    store(mainDb(), [row("s-main", 1, 1)]);
    store(profileDb("a"), [row("s-a", 2, 2)]);
    store(profileDb("b"), [row("s-b", 3, 3)]);
    const other = store(join(root, "other", "state.db"), [row("s-other", 4, 4)]);
    const { agents, payload } = runUsage([pathless, { agent: "hermes", alias: "hermes-a", enabled: true, path: other }]);
    const hermes = agents.filter((a) => a.agent === "hermes");
    expect(hermes.map((a) => a.alias).sort()).toEqual(["hermes", "hermes-a", "hermes-a-store", "hermes-b"]);
    expect(hermes.find((a) => a.alias === "hermes-a-store")!.path).toBe(profileDb("a"));
    expect(hermes.find((a) => a.alias === "hermes-b")!.path).toBe(profileDb("b"));
    expect(payload.events.map((e) => [e.alias, e.sessionId]).sort()).toEqual([
      ["hermes", "s-main"],
      ["hermes-a", "s-other"],
      ["hermes-a-store", "s-a"],
      ["hermes-b", "s-b"],
    ]);
  });
});

// ------------------------------------------------------------------ A3.3
describe("A3.3 a broken profile db is a failed source, the others still count", () => {
  test("garbage bytes and wrong schema -> failedSources; good profile and main tokens counted", async () => {
    store(mainDb(), [row("s-main", 10, 5)]);
    store(profileDb("good"), [row("s-good", 100, 50)]);
    writeText(profileDb("garbage"), "this is not a sqlite database ".repeat(200));
    mkdirSync(join(home, ".hermes", "profiles", "schema"), { recursive: true });
    const wrong = new Database(profileDb("schema"));
    wrong.exec("CREATE TABLE other (id TEXT)");
    wrong.close();

    const { payload } = runUsage([pathless]);
    const source = (alias: string) => payload.sources.find((s) => s.source === `hermes:${alias}`);
    for (const alias of ["hermes-garbage", "hermes-schema"]) {
      expect(source(alias)?.failed).toBeTruthy();
      expectAmount(expect, source(alias)!.shipped, amt(0, 0));
    }
    expect(source("hermes-good")?.failed).toBeNull();
    expectAmount(expect, source("hermes-good")!.shipped, amt(1, 150));

    const r = await report(payload);
    expect([...r.reconcile.failedSources].sort()).toEqual(["main2/hermes:hermes-garbage", "main2/hermes:hermes-schema"]);
    expect(r.totals.tokens.total).toBe(165);
    expect(r.reconcile.ok).toBe(true);
    expect(r.reconcile.complete).toBe(false);
  });
});

// ------------------------------------------------------------------ A3.4
describe("A3.4 a session mirrored in the main db and a profile db", () => {
  test("is counted once, reported as duplicate, reconcile ok", async () => {
    store(mainDb(), [row("s-mirror", 100, 50)]);
    store(profileDb("a"), [row("s-mirror", 100, 50), row("s-only", 4, 3)]);

    const { payload } = runUsage([pathless]);
    const r = await report(payload);
    expect(r.totals.tokens.total).toBe(157);
    expect(r.totals.events).toBe(2);
    const duplicates = r.reconcile.sources.reduce((n: number, s: any) => n + s.duplicates.events, 0);
    expect(duplicates).toBeGreaterThanOrEqual(1);
    expect(r.reconcile.ok).toBe(true);
    expect(r.reconcile.complete).toBe(true);
  });
});
