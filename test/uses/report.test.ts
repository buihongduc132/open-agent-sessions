/**
 * RED [U3][U4]: statuses, dedupe, name resolution and rows. Module: src/uses/report.ts (pure).
 */
import { describe, expect, test } from "bun:test";
import type {
  CatalogEntry, ItemKind, ReportItem, SkillsReport, UseEvent, UseRow, UseSource, UsesPayload,
} from "../../src/uses/types";
import { NOW, WINDOW, at, cmdPath, load, markerBlock, use } from "./fixtures";
import { slashCommand } from "./stores";

const OLD = "2026-09-01T00:00:00.000Z";
const FIVE_DAYS_AGO = "2026-12-19T12:00:00.000Z";

function entry(kind: ItemKind, name: string, over: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    kind, name, description: `does ${name}`, family: null, legacy: false, addedAt: OLD, formerNames: [],
    path: `/nonexistent-oas/${kind}/${name}.md`,
    ...over,
  };
}

const source = (host: string, over: Partial<UseSource> = {}): UseSource => ({
  host, source: "claude:main", oldest: "2026-11-28T00:00:00.000Z", typedOldest: null, events: 0, failed: null, ...over,
});

function payload(events: UseEvent[], host = "bhd-main4", over: Partial<UsesPayload> = {}): UsesPayload {
  return { host, window: WINDOW, events, sources: [source(host)], links: [], ...over };
}

async function build(
  catalog: CatalogEntry[],
  events: UseEvent[],
  over: { payloads?: UsesPayload[]; offline?: unknown[]; kind?: ItemKind } = {},
): Promise<SkillsReport> {
  const { buildSkillsReport } = await load("uses/report");
  return buildSkillsReport({
    payloads: over.payloads ?? [payload(events)],
    offline: over.offline ?? [],
    catalog,
    window: WINDOW,
    generatedAt: NOW.toISOString(),
    ...(over.kind ? { kind: over.kind } : {}),
  });
}

const item = (r: SkillsReport, name: string, kind: ItemKind = "cmd"): ReportItem => {
  const found = r.items.filter((i) => i.name === name && i.kind === kind);
  expect(found.length).toBe(1);
  return found[0];
};
const sessions = (name: string, n: number): UseEvent[] =>
  Array.from({ length: n }, (_, i) => use({ name, sessionId: `${name}-s${i}`, ts: at(i) }));
const used = (r: SkillsReport) => r.items.filter((i) => i.sessions > 0).map((i) => `${i.kind}:${i.name}`).sort();
const unlisted = (r: SkillsReport) => r.unlisted.map((u) => u.name).sort();

describe("status (frozen ItemStatus)", () => {
  const catalog = [
    entry("cmd", "a-never"),
    entry("cmd", "b-rare"),
    entry("cmd", "c-used"),
    entry("cmd", "d-new", { addedAt: FIVE_DAYS_AGO }),
    entry("cmd", "e-undated", { addedAt: null }),
    entry("cmd", "f-undated-used", { addedAt: null }),
  ];
  const events = [...sessions("b-rare", 2), ...sessions("c-used", 3), ...sessions("f-undated-used", 1)];

  test("0 / 2 / 3 sessions -> never / rare / used; added in the window -> new (C3); no date -> undated", async () => {
    const r = await build(catalog, events);
    expect(r.items.map((i) => [i.name, i.sessions, i.uses, i.status])).toEqual([
      ["c-used", 3, 3, "used"],
      ["b-rare", 2, 2, "rare"],
      ["f-undated-used", 1, 1, "rare"],
      ["a-never", 0, 0, "never"],
      ["d-new", 0, 0, "new"],
      ["e-undated", 0, 0, "undated"],
    ]);
    expect(item(r, "c-used").lastUsed).toBe(at(2));
    expect(item(r, "a-never").lastUsed).toBeNull();
    expect(item(r, "a-never").description).toBe("does a-never");
  });

  test("two uses 5 minutes apart in one session -> 1 session, 2 uses", async () => {
    const r = await build([entry("cmd", "spb-plan")], [use({ ts: at(0) }), use({ ts: at(5) })]);
    expect([item(r, "spb-plan").sessions, item(r, "spb-plan").uses]).toEqual([1, 2]);
    expect(r.excluded.duplicate).toBe(0);
  });

  test("events outside the window are not counted", async () => {
    const r = await build([entry("cmd", "spb-plan")], [use({ ts: "2026-11-01T00:00:00.000Z" })]);
    expect(item(r, "spb-plan").status).toBe("never");
    expect(r.rows).toEqual([]);
  });

  test("window, generatedAt and sources pass through", async () => {
    const r = await build([entry("cmd", "spb-plan")], []);
    expect(r.window).toEqual(WINDOW);
    expect(r.generatedAt).toBe(NOW.toISOString());
    expect(r.sources).toEqual([source("bhd-main4")]);
    expect(r.hosts).toEqual([{ name: "bhd-main4", state: "live" }]);
  });
});

describe("what does not count (D4, D5, D6)", () => {
  const catalog = [entry("cmd", "spb-plan"), entry("skill", "abw")];

  test("same-minute hook marker + emoji of one prompt -> 1 use + duplicate 1 (D5)", async () => {
    const r = await build(catalog, [use({ how: "typed", ts: at(0) }), use({ how: "typed", loose: true, ts: at(0, 20) })]);
    expect([item(r, "spb-plan").sessions, item(r, "spb-plan").uses]).toEqual([1, 1]);
    expect(r.excluded).toEqual({ edit: 0, scan: 0, maintenance: 0, duplicate: 1 });
    expect(r.rows.map((x) => [x.typed, x.called, x.read])).toEqual([[1, 0, 0]]);
  });

  test("another how within the same minute is its own use", async () => {
    const r = await build(catalog, [use({ how: "typed", ts: at(0) }), use({ how: "called", ts: at(0, 20) })]);
    expect(item(r, "spb-plan").uses).toBe(2);
    expect(r.excluded.duplicate).toBe(0);
  });

  test("a session mirrored on 2 hosts -> 1 use", async () => {
    const one = use({ host: "bhd-main4" });
    const two = use({ host: "bhd-main2" });
    const r = await build(catalog, [], { payloads: [payload([one], "bhd-main4"), payload([two], "bhd-main2")] });
    expect([item(r, "spb-plan").sessions, item(r, "spb-plan").uses]).toEqual([1, 1]);
    expect(r.rows.length).toBe(1);
    expect(r.excluded.duplicate).toBe(1);
  });

  test("edit is no use; a read in a session that also edits the item is maintenance (D6)", async () => {
    const skill = { kind: "skill" as const, name: "abw" };
    const r = await build(catalog, [
      use({ ...skill, how: "read", ts: at(0) }),
      use({ ...skill, how: "edit", ts: at(5) }),
      use({ ...skill, how: "read", ts: at(10), sessionId: "s-other" }),
    ]);
    expect([item(r, "abw", "skill").sessions, item(r, "abw", "skill").uses]).toEqual([1, 1]);
    expect(r.excluded).toEqual({ edit: 1, scan: 0, maintenance: 1, duplicate: 0 });
    expect(r.rows.map((x) => x.sessionId)).toEqual(["s-other"]);
  });

  test("a call by name in a session that edits the item still counts", async () => {
    const r = await build(catalog, [use({ how: "called", ts: at(0) }), use({ how: "edit", ts: at(5) })]);
    expect(item(r, "spb-plan").uses).toBe(1);
    expect(r.excluded.maintenance).toBe(0);
  });

  test("scan is no use (D4)", async () => {
    const r = await build(catalog, [use({ how: "scan" }), use({ kind: "skill", name: "abw", how: "scan" })]);
    expect(used(r)).toEqual([]);
    expect(r.excluded).toEqual({ edit: 0, scan: 2, maintenance: 0, duplicate: 0 });
    expect(r.rows).toEqual([]);
  });
});

describe("item identity", () => {
  const catalog = [
    entry("cmd", "new-name", { formerNames: ["old-name"] }),
    entry("cmd", "illustrate-context"),
    entry("cmd", "gate-context"),
    entry("cmd", "abw-remote"),
    entry("cmd", "wkf__cheering"),
    entry("cmd", "abw"),
    entry("cmd", "only-cmd"),
    entry("skill", "abw"),
    entry("skill", "only-skill"),
  ];

  test("a former name counts for the current item", async () => {
    const r = await build(catalog, [use({ name: "old-name" })]);
    expect(used(r)).toEqual(["cmd:new-name"]);
    expect(r.unlisted).toEqual([]);
  });

  const loose: [string, string][] = [
    ["illustrate", "illustrate-context"],
    ["abw-remote-pi", "abw-remote"],
    ["wkf-cheering", "wkf__cheering"],
    ["cheering", "wkf__cheering"],
  ];
  for (const [typedName, itemName] of loose) {
    test(`loose :cmd-pallet-${typedName}: -> ${itemName}; the exact-only form stays unlisted`, async () => {
      const r = await build(catalog, [use({ name: typedName, how: "typed", loose: true })]);
      expect(used(r)).toEqual([`cmd:${itemName}`]);
      const exact = await build(catalog, [use({ name: typedName, how: "typed", loose: false })]);
      expect(used(exact)).toEqual([]);
      expect(unlisted(exact)).toEqual([typedName]);
    });
  }

  test("a slug suffix that fits 2 items is unlisted", async () => {
    const r = await build(catalog, [use({ name: "context", how: "typed", loose: true })]);
    expect(used(r)).toEqual([]);
    expect(unlisted(r)).toEqual(["context"]);
  });

  test("marker (full name) + emoji (short name) of one prompt -> 1 use", async () => {
    const r = await build(catalog, [
      use({ name: "illustrate-context", how: "typed", ts: at(0) }),
      use({ name: "illustrate", how: "typed", loose: true, ts: at(0, 1) }),
    ]);
    expect(item(r, "illustrate-context").uses).toBe(1);
    expect(r.excluded.duplicate).toBe(1);
  });

  test("`any` in both catalogs: skill for called / read, cmd for typed", async () => {
    const any = (how: "typed" | "called" | "read") => use({ kind: "any", name: "abw", how });
    expect(used(await build(catalog, [any("called")]))).toEqual(["skill:abw"]);
    expect(used(await build(catalog, [any("read")]))).toEqual(["skill:abw"]);
    expect(used(await build(catalog, [any("typed")]))).toEqual(["cmd:abw"]);
  });

  test("`any` in one catalog takes that kind; an unknown name is unlisted with its counts", async () => {
    const r = await build(catalog, [
      use({ kind: "any", name: "only-cmd" }),
      use({ kind: "any", name: "only-skill" }),
      use({ kind: "any", name: "superpowers:writing-plans", ts: at(1) }),
      use({ kind: "any", name: "superpowers:writing-plans", ts: at(9), sessionId: "s2" }),
    ]);
    expect(used(r)).toEqual(["cmd:only-cmd", "skill:only-skill"]);
    expect(r.unlisted).toEqual([{ name: "superpowers:writing-plans", sessions: 2, uses: 2, lastUsed: at(9) }]);
  });

  test("typed /compact and /help give no use; a by-name call `compact` is unlisted", async () => {
    const { detectTyped } = await load("uses/detect");
    const typed = ["/compact", "/help", slashCommand("compact"), slashCommand("help")].flatMap((text) => detectTyped(text));
    const events = [...typed.map((ref: object) => use(ref as Partial<UseEvent>)), use({ kind: "any", name: "compact" })];
    const r = await build([entry("cmd", "ralph-ralph-session-compact"), entry("cmd", "help")], events);
    expect(item(r, "ralph-ralph-session-compact").sessions).toBe(0);
    expect(item(r, "help").sessions).toBe(0);
    expect(unlisted(r)).toEqual(["compact"]);
  });

  test("--kind: items and rows of one kind only", async () => {
    const r = await build(catalog, [use({ name: "only-cmd" }), use({ kind: "skill", name: "only-skill" })], { kind: "skill" });
    expect(r.items.map((i) => i.name)).toEqual(["only-skill", "abw"]);
    expect(r.items.every((i) => i.kind === "skill")).toBe(true);
    expect(r.rows.map((x) => x.name)).toEqual(["only-skill"]);
  });
});

describe("A1.3 a typed /name may be a skill", () => {
  const typedEvents = async (...texts: string[]): Promise<UseEvent[]> => {
    const { detectTyped } = await load("uses/detect");
    return texts.flatMap((text) => detectTyped(text)).map((ref: object) => use(ref as Partial<UseEvent>));
  };

  for (const text of ["/abw go", slashCommand("abw")]) {
    test(`${JSON.stringify(text.split("\n")[0])}: skill only -> the skill; both catalogs -> the cmd`, async () => {
      const events = await typedEvents(text);
      expect(used(await build([entry("skill", "abw")], events))).toEqual(["skill:abw"]);
      expect(used(await build([entry("skill", "abw"), entry("cmd", "abw")], events))).toEqual(["cmd:abw"]);
    });
  }

  test("/pi:abw names a cmd: it does not count for the skill", async () => {
    const r = await build([entry("skill", "abw")], await typedEvents("/pi:abw"));
    expect(used(r)).toEqual([]);
    expect(unlisted(r)).toEqual(["abw"]);
  });

  test("slash command + hook marker of one prompt -> 1 use", async () => {
    const { detectInjected } = await load("uses/detect");
    const marker = detectInjected(markerBlock("spb-plan", cmdPath("spb-plan"))).map((ref: object) => use(ref as Partial<UseEvent>));
    const r = await build([entry("cmd", "spb-plan")], [...(await typedEvents(slashCommand("spb-plan"))), ...marker]);
    expect(item(r, "spb-plan").uses).toBe(1);
    expect(r.excluded.duplicate).toBe(1);
  });
});

describe(":cli-skill-x: loose match", () => {
  const catalog = [entry("skill", "pdf-documents"), entry("skill", "verifier-loop"), entry("cmd", "abw-remote")];
  const emoji = async (name: string): Promise<SkillsReport> => {
    const { detectTyped } = await load("uses/detect");
    return build(catalog, detectTyped(`:cli-skill-${name}:`).map((ref: object) => use(ref as Partial<UseEvent>)));
  };

  test("by slug and by unique slug suffix", async () => {
    expect(used(await emoji("pdf_documents"))).toEqual(["skill:pdf-documents"]);
    expect(used(await emoji("loop"))).toEqual(["skill:verifier-loop"]);
  });
  test("a by-name call of a near name stays unlisted", async () => {
    const r = await build(catalog, [use({ kind: "any", name: "loop" })]);
    expect(used(r)).toEqual([]);
    expect(unlisted(r)).toEqual(["loop"]);
  });
  test("a skill emoji does not count for a cmd", async () => {
    const r = await emoji("abw-remote");
    expect(used(r)).toEqual([]);
    expect(unlisted(r)).toEqual(["abw-remote"]);
  });
});

describe("rows and hosts [U4]", () => {
  const catalog = [entry("cmd", "spb-plan")];

  test("C1: one row per item, session and day, with harness, machine, session id, thread", async () => {
    const events = [
      use({ sessionId: "s1", agent: "claude", alias: "clipwx", how: "typed", ts: at(0) }),
      use({ sessionId: "s1", agent: "claude", alias: "clipwx", how: "read", ts: at(5) }),
      use({ sessionId: "s1", agent: "claude", alias: "clipwx", how: "read", ts: at(15) }),
      use({ sessionId: "s1", agent: "claude", alias: "clipwx", how: "called", ts: "2026-12-21T00:00:01.000Z" }),
      use({ sessionId: "s2", agent: "codex", ts: at(1), project: null }),
    ];
    const main2 = [use({ host: "bhd-main2", sessionId: "s3", agent: "pi", ts: at(2) })];
    const r = await build(catalog, [], {
      payloads: [
        payload(events, "bhd-main4", { links: [["s1", "C1:111.1"], ["s1", "C2:222.2"]] }),
        payload(main2, "bhd-main2"),
      ],
    });
    const row = (over: Partial<UseRow>): UseRow => ({
      kind: "cmd", name: "spb-plan", host: "bhd-main4", agent: "claude", alias: "clipwx", sessionId: "s1",
      project: "proj-alpha", thread: "C1:111.1", day: "2026-12-20", typed: 0, called: 0, read: 0, last: "", ...over,
    });
    const got = [...r.rows].sort((a, b) => `${a.sessionId}|${a.day}`.localeCompare(`${b.sessionId}|${b.day}`));
    expect(got).toEqual([
      row({ typed: 1, read: 2, last: at(15) }),
      row({ day: "2026-12-21", called: 1, last: "2026-12-21T00:00:01.000Z" }),
      row({ sessionId: "s2", agent: "codex", alias: "main", project: null, thread: null, called: 1, last: at(1) }),
      row({ sessionId: "s3", agent: "pi", alias: "main", host: "bhd-main2", thread: null, called: 1, last: at(2) }),
    ]);
    expect([item(r, "spb-plan").sessions, item(r, "spb-plan").uses, item(r, "spb-plan").status]).toEqual([3, 6, "used"]);
  });

  test("host state: answered = live, saved payload = stale, no payload = offline", async () => {
    const r = await build(catalog, [], {
      payloads: [payload([], "bhd-main4"), payload([use({ host: "bhd-main2" })], "bhd-main2")],
      offline: [
        { name: "bhd-main2", error: "timeout", savedAt: "2026-12-23T00:00:00.000Z" },
        { name: "bhd-pad1", error: "no route" },
      ],
    });
    expect([...r.hosts].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "bhd-main2", state: "stale", savedAt: "2026-12-23T00:00:00.000Z", error: "timeout" },
      { name: "bhd-main4", state: "live" },
      { name: "bhd-pad1", state: "offline", error: "no route" },
    ]);
    expect(item(r, "spb-plan").sessions).toBe(1);
    expect(r.sources.map((s) => s.host).sort()).toEqual(["bhd-main2", "bhd-main4"]);
  });
});

describe("BN-141 summary & item.perf", () => {
  test("emits summary (totalSessions, totalTurns, normalizedUsdPer1MTokens=3.0) and per-item perf metrics", async () => {
    const catalog = [
      entry("skill", "abw", { descBytes: 40, bodyBytes: 2000 } as any),
      entry("cmd", "spb-plan", { descBytes: 0, bodyBytes: 500 } as any),
    ];
    const events = [
      use({ kind: "skill", name: "abw", sessionId: "s1", ts: at(0), loadCalls: 2, loadMs: 1000, loadTokens: 400 } as any),
      use({ kind: "skill", name: "abw", sessionId: "s2", ts: at(5), loadCalls: 3, loadMs: 2000, loadTokens: 600 } as any),
      use({ kind: "skill", name: "abw", sessionId: "s3", ts: at(10), loadCalls: 4, loadMs: 5000, loadTokens: 1000 } as any),
      use({ kind: "cmd", name: "spb-plan", sessionId: "s1", ts: at(15), loadCalls: 1, loadMs: 200, loadTokens: 100 } as any),
    ];
    const r = (await build(catalog, [], {
      payloads: [payload(events, "bhd-main4", { sessionCount: 5, turnCount: 10 } as any)],
    })) as any;

    expect(r.summary).toEqual({
      totalSessions: 5,
      totalTurns: 10,
      normalizedUsdPer1MTokens: 3.0,
    });

    const abw = item(r, "abw", "skill") as any;
    // globalContextTokens = Math.ceil(40 / 4) * 10 = 100
    // loadTokensTotal = 400 + 600 + 1000 = 2000
    // loadUsd = (2000 / 1_000_000) * 3.0 = 0.006
    // globalContextUsd = (100 / 1_000_000) * 3.0 = 0.0003
    expect(abw.perf).toMatchObject({
      loadCallsAvg: 3,
      loadMsP50: 2000,
      loadMsP95: 5000,
      loadMsTotal: 8000,
      loadTokensTotal: 2000,
      globalContextTokens: 100,
    });
    expect(abw.perf.loadUsd).toBeCloseTo((2000 / 1_000_000) * 3.0, 8);
    expect(abw.perf.globalContextUsd).toBeCloseTo((100 / 1_000_000) * 3.0, 8);

    const spb = item(r, "spb-plan", "cmd") as any;
    expect(spb.perf).toMatchObject({
      loadCallsAvg: 1,
      loadMsP50: 200,
      loadMsP95: 200,
      loadMsTotal: 200,
      loadTokensTotal: 100,
      globalContextTokens: 0,
      globalContextUsd: 0,
    });
    expect(spb.perf.loadUsd).toBeCloseTo((100 / 1_000_000) * 3.0, 8);
  });
});
