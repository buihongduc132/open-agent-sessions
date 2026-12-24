/**
 * RED: window + CLI (R5, R11, R12). Modules: src/usage/window.ts, src/cli/usage.ts.
 * runUsage(argv) takes the parsed option record of bin/oas (same convention as runStats).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { AdapterRegistry } from "../../src/core/types";
import type { UsagePayload } from "../../src/usage/types";
import {
  BOARD, IN, IN_S, PROMPT, SECRET, WINDOW, captureStderr, claudeStreamRecords, codexDb, ctx, hermesDb, ledger, load,
  opencodeDb, piFile, quotaFile, tmp, writeJsonl, writeText,
} from "./fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

const NOW = new Date("2026-12-24T12:00:00.000Z");
const ms = (w: { since: string; until: string }) => [Date.parse(w.since), Date.parse(w.until)];
const at = (s: string) => Date.parse(s);

describe("parseUsageWindow", () => {
  const parse = async (o: object) => (await load("usage/window")).parseUsageWindow(o, NOW);

  test("default since = now-7d, until = now", async () => {
    expect(ms(await parse({}))).toEqual([at("2026-12-17T12:00:00Z"), NOW.getTime()]);
  });
  test("relative m / h / d and ISO", async () => {
    expect(ms(await parse({ since: "30m" }))[0]).toBe(at("2026-12-24T11:30:00Z"));
    expect(ms(await parse({ since: "24h" }))[0]).toBe(at("2026-12-23T12:00:00Z"));
    expect(ms(await parse({ since: "2d", until: "1d" }))).toEqual([at("2026-12-22T12:00:00Z"), at("2026-12-23T12:00:00Z")]);
    expect(ms(await parse({ since: "2026-12-01T00:00:00Z", until: "2026-12-02T00:00:00Z" }))).toEqual([at("2026-12-01T00:00:00Z"), at("2026-12-02T00:00:00Z")]);
  });
  test("bad value -> UsageArgError naming the token; since > until -> UsageArgError", async () => {
    const { parseUsageWindow } = await load("usage/window");
    const { UsageArgError } = await load("usage/types");
    expect(() => parseUsageWindow({ since: "yesterweek" }, NOW)).toThrow(UsageArgError);
    try {
      parseUsageWindow({ until: "5y" }, NOW);
      throw new Error("did not throw");
    } catch (e) {
      expect((e as { token: string }).token).toBe("5y");
    }
    expect(() => parseUsageWindow({ since: "1d", until: "2d" }, NOW)).toThrow(UsageArgError);
  });
});

describe("parseUsageArgs", () => {
  const parse = async (o: object) => (await load("cli/usage")).parseUsageArgs(o);

  test("defaults and flags", async () => {
    expect(await parse({})).toMatchObject({ groupBy: ["project"], localOnly: false });
    expect(await parse({ "group-by": "ticket,topic", format: "text", "local-only": true, "board-snapshot": "/b", "quota-snapshot": "/q" })).toMatchObject({
      groupBy: ["ticket", "topic"], format: "text", localOnly: true, boardPath: "/b", quotaPath: "/q",
    });
  });
  test("each of the 6 axes is accepted", async () => {
    for (const axis of ["host", "provider", "model", "project", "ticket", "topic"]) {
      expect((await parse({ "group-by": axis })).groupBy).toEqual([axis]);
    }
  });
  test("max 3 axes; unknown axis throws with the token", async () => {
    expect((await parse({ "group-by": "host,provider,model" })).groupBy.length).toBe(3);
    const { parseUsageArgs } = await load("cli/usage");
    const { UsageArgError } = await load("usage/types");
    expect(() => parseUsageArgs({ "group-by": "host,provider,model,project" })).toThrow(UsageArgError);
    expect(() => parseUsageArgs({ "group-by": "colour" })).toThrow(/colour/);
  });
});

/** Payload collected from real fixture stores whose messages carry the prompt and secret strings. */
async function realPayload(): Promise<UsagePayload> {
  const x = await load("usage/extract");
  const claude = writeJsonl(join(root, "p", "sess-c1.jsonl"), claudeStreamRecords());
  const codex = codexDb(join(root, "state_5.sqlite"), [{ id: "t1", tokens: 777, updated: IN_S }]);
  const opencode = opencodeDb(join(root, "opencode.db"), "oc-1", [{ id: "m1", input: 100, output: 20, cost: 0.5 }]);
  const pi = piFile(join(root, "pi.jsonl"), "pi-s1", [{ id: "e1", input: 10, output: 5 }]);
  const hermes = hermesDb(join(root, "hermes.db"), [{ id: "h1", started: IN_S, input: 7, output: 3 }]);
  const handle = (agent: string, getUsage: () => unknown) => ({ agent, alias: "main", version: "1", listSessions: async () => [], getUsage });
  const registry = {
    adapters: [
      handle("claude", () => x.extractClaudeUsage([claude], ctx("claude", "main", ""))),
      handle("codex", () => x.extractCodexUsage(codex, ctx("codex", "main", ""))),
      handle("opencode", () => x.extractOpencodeUsage(opencode, ctx("opencode", "main", ""))),
      handle("pi", () => x.extractPiUsage([pi], ctx("pi", "main", ""))),
      handle("hermes", () => x.extractHermesUsage(hermes, ctx("hermes", "main", ""))),
    ],
  } as unknown as AdapterRegistry;
  ledger(join(root, "state"), "app-cc", [["sess-c1", "C1", "111.1"]]);
  const quotaPath = quotaFile(join(root, "quota.json"));
  return (await load("usage/collect")).collectLocalUsage(registry, "main2", WINDOW, { stateDir: join(root, "state"), quotaPath });
}

async function run(argv: Record<string, string | number | boolean>, deps: Record<string, unknown> = {}) {
  const { runUsage } = await load("cli/usage");
  let out = "";
  let err = "";
  const cap = captureStderr();
  try {
    const code: number = await runUsage(argv, { out: (s: string) => (out += s), err: (s: string) => (err += s) }, deps);
    return { code, out, err: err + cap.lines.join("") };
  } finally {
    cap.stop();
  }
}

const boardFile = () => writeText(join(root, "board.json"), JSON.stringify(BOARD));
const window = { since: WINDOW.since, until: WINDOW.until };
const depsFor = (p: UsagePayload, boardPath: string) => ({ now: NOW, boardPath, collect: async () => ({ payloads: [p], offline: [] }) });

describe("runUsage", () => {
  const argErrors: [string, Record<string, string>, RegExp][] = [
    ["unknown axis", { "group-by": "colour" }, /colour/],
    ["4 axes", { "group-by": "host,provider,model,project" }, /project/],
    ["bad --since", { since: "yesterweek" }, /yesterweek/],
    ["since > until", { since: "2026-12-20T00:00:00Z", until: "2026-12-10T00:00:00Z" }, /2026-12-(20|10)/],
  ];
  for (const [name, argv, token] of argErrors) {
    test(`${name} -> exit 2, one stderr line naming the token, nothing collected`, async () => {
      let collected = 0;
      const r = await run(argv, { now: NOW, collect: async () => (collected++, { payloads: [], offline: [] }) });
      expect(r.code).toBe(2);
      const lines = r.err.split("\n").filter((l) => l.trim());
      expect(lines.length).toBe(1);
      expect(lines[0]).toMatch(token);
      expect(r.out).toBe("");
      expect(collected).toBe(0);
    });
  }

  test("JSON report: reconciled, attributed, and free of prompt/secret text", async () => {
    const p = await realPayload();
    const r = await run({ ...window, format: "json", "group-by": "ticket" }, depsFor(p, boardFile()));
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    // claude 1400 + codex 777 + opencode 120 + pi 15 + hermes 10
    expect(report.totals.tokens.total).toBe(2322);
    expect(report.reconcile.ok).toBe(true);
    expect(report.attribution.boardAvailable).toBe(true);
    expect(report.groups.find((g: any) => g.key.ticket === "BHD-7").tokens.total).toBe(1400);
    expect(report.unattributed.ticket).toBe(922); // 2322 - 1400
    for (const text of [r.out, r.err]) {
      expect(text).not.toContain(PROMPT);
      expect(text).not.toContain(SECRET);
    }
  });

  test("text report: reconcile line, quota rows, session-level mark, no prompt/secret text", async () => {
    const p = await realPayload();
    const r = await run({ ...window, format: "text" }, depsFor(p, boardFile()));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/reconcile.*ok/i);
    expect(r.out).toMatch(/Claude.*5h|5h.*Claude/);
    expect(r.out).toMatch(/Claude.*7d|7d.*Claude/);
    expect(r.out).toMatch(/Gemini.*5h|5h.*Gemini/);
    expect(r.out).toContain("proj-alpha");
    expect(r.out).toContain("~"); // codex thread + hermes are session-level
    expect(r.out).not.toContain(PROMPT);
    expect(r.out).not.toContain(SECRET);
  });

  test("events format is the UsagePayload, free of prompt/secret text", async () => {
    const p = await realPayload();
    const r = await run({ ...window, format: "events", "local-only": true }, depsFor(p, boardFile()));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.host).toBe("main2");
    expect(out.events.length).toBe(p.events.length);
    expect(out.requestSessions).toEqual(p.requestSessions);
    expect(r.out).not.toContain(PROMPT);
    expect(r.out).not.toContain(SECRET);
  });

  test("missing board -> stderr warning, boardAvailable false, run still succeeds", async () => {
    const p = await realPayload();
    const missing = join(root, "no-board.json");
    const r = await run({ ...window, format: "json", "group-by": "topic" }, depsFor(p, missing));
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    expect(report.attribution).toMatchObject({ boardAvailable: false, boardCapturedAt: null, boardPath: missing });
    expect(r.err).toMatch(/board/i);
    expect(report.unattributed.topic).toBe(2322);
  });

  test("collector failure -> exit 1", async () => {
    const r = await run(window, { now: NOW, boardPath: boardFile(), collect: async () => { throw new Error("kaput"); } });
    expect(r.code).toBe(1);
    expect(r.err).toContain("kaput");
  });
});

describe("bin/oas usage", () => {
  test("dispatches usage: bad axis exits 2 and names the token", () => {
    const repo = join(import.meta.dir, "..", "..");
    const p = Bun.spawnSync(["bun", join(repo, "bin", "oas"), "usage", "--group-by", "colour"], {
      cwd: root,
      env: { ...process.env, HOME: root },
    });
    expect(p.exitCode).toBe(2);
    expect(p.stderr.toString()).toContain("colour");
  });
});
