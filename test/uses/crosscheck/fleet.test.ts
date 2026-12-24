/**
 * RED: plan Amendment A3 rule A3.2: what is pulled from a peer, what is kept, and what a saved payload can prove.
 * The fake peer honours `--since` / `--until`, as `oas skills --format events` does.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config, HostEntry } from "../../../src/config/types";
import type { UseEvent, UsesPayload } from "../../../src/uses/types";
import { NOW, WINDOW, load, sandbox, use } from "../fixtures";

let home: string;
let done: () => void;
beforeEach(() => ({ home, done } = sandbox()));
afterEach(() => done());

/** 90 days back from NOW. */
const WIDE = { since: "2026-09-25T12:00:00.000Z", until: NOW.toISOString() };
const PAST = { since: "2026-11-20T00:00:00.000Z", until: "2026-11-30T00:00:00.000Z" };

const config = {
  agents: [],
  host_name: "bhd-main4",
  hosts: [{ name: "bhd-main2", ssh: "bhd-main2", oas: "/x/oas", enabled: true, timeout_s: 5 } as HostEntry],
} as unknown as Config;

/** A use of the peer; the session id names it. */
const pi = (sessionId: string, ts: string): UseEvent => use({ host: "peer", agent: "pi", sessionId, ts });

interface PeerSource {
  source: string;
  oldest: string | null;
  typedOldest: string | null;
}
const PI_SOURCE: PeerSource[] = [{ source: "pi:main", oldest: "2026-10-01T00:00:00.000Z", typedOldest: null }];

type Run = (h: HostEntry, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
const down: Run = async () => ({ exitCode: 255, stdout: "", stderr: "ssh: timed out\n" });

function peer(uses: UseEvent[], sources: PeerSource[] = PI_SOURCE, asked: string[][] = []): Run {
  return async (_h, args) => {
    asked.push(args);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    const window = { since: value("--since"), until: value("--until") };
    const events = uses.filter((e) => e.ts >= window.since && e.ts <= window.until);
    const payload: UsesPayload = {
      host: "peer",
      window,
      events,
      sources: sources.map((s) => ({
        ...s, host: "peer", failed: null, events: events.filter((e) => `${e.agent}:${e.alias}` === s.source).length,
      })),
      links: [],
    };
    return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
  };
}

async function fleet(runRemote: Run, window = WINDOW, now: Date = NOW) {
  return (await load("uses/collect")).collectFleetUses(config, home, window, { runRemote, now });
}
/** The payload of the peer (the local one is first). */
const remote = (out: { payloads: UsesPayload[] }): UsesPayload => out.payloads[1];
const sessions = (p: UsesPayload) => p.events.map((e) => e.sessionId).sort();
const report = async (out: object, window = WINDOW) =>
  (await load("uses/report")).buildSkillsReport({ ...out, catalog: [], window, generatedAt: NOW.toISOString() });

describe("A3.2 the peer is pulled for at least the last 45 days, up to now", () => {
  const cases: [string, { since: string; until: string }, string][] = [
    ["asked 45 days", WINDOW, WINDOW.since],
    ["asked 90 days", WIDE, WIDE.since],
    ["asked 7 days", { since: "2026-12-17T12:00:00.000Z", until: NOW.toISOString() }, WINDOW.since],
    ["asked a past window inside 45 days", PAST, WINDOW.since],
    ["asked a window before that", { since: "2026-09-01T00:00:00.000Z", until: "2026-09-30T00:00:00.000Z" }, "2026-09-01T00:00:00.000Z"],
  ];
  for (const [name, window, since] of cases) {
    test(`${name}: remote args`, async () => {
      const asked: string[][] = [];
      await fleet(peer([], PI_SOURCE, asked), window);
      expect(asked).toEqual([["skills", "--local-only", "--format", "events", "--since", since, "--until", "2026-12-24T12:00:00.000Z"]]);
    });
  }

  const around = [
    pi("s-before", "2026-11-19T23:59:59.000Z"),
    pi("s-first", PAST.since),
    pi("s-mid", "2026-11-25T00:00:00.000Z"),
    pi("s-last", PAST.until),
    pi("s-now", "2026-12-20T00:00:00.000Z"),
  ];

  test("live answer: the asked window is applied here and events are counted again", async () => {
    const out = await fleet(peer(around), PAST);
    expect(sessions(remote(out))).toEqual(["s-first", "s-last", "s-mid"]);
    expect(remote(out).sources[0].events).toBe(3);
    expect((await report(out, PAST)).unlisted.map((u: { name: string; sessions: number }) => [u.name, u.sessions])).toEqual([["spb-plan", 3]]);
  });

  test("saved answer: the asked window is applied too and events are counted again", async () => {
    await fleet(peer(around));
    const out = await fleet(down, PAST);
    expect(sessions(remote(out))).toEqual(["s-first", "s-last", "s-mid"]);
    expect(remote(out).sources[0].events).toBe(3);
  });

  test("a run with a past window, then the peer is down -> the current data is there", async () => {
    await fleet(peer(around), PAST);
    const out = await fleet(down);
    expect(sessions(remote(out))).toEqual(["s-before", "s-first", "s-last", "s-mid", "s-now"]);
    expect(remote(out).sources[0].events).toBe(5);
  });

  test("90-day run, then 45-day run, then down -> the uses since the first run are there", async () => {
    const first = [pi("s-old", "2026-10-15T00:00:00.000Z"), pi("s-recent", "2026-12-10T00:00:00.000Z")];
    const then = new Date("2026-12-20T00:00:00.000Z");
    await fleet(peer(first), { since: WIDE.since, until: then.toISOString() }, then);
    await fleet(peer([...first, pi("s-since-first", "2026-12-21T00:00:00.000Z")]));
    const out = await fleet(down, WIDE);
    expect(sessions(remote(out))).toContain("s-recent");
    expect(sessions(remote(out))).toContain("s-since-first");
    // the newest saved answer starts 45 days back: it proves nothing before that
    expect(remote(out).sources[0].oldest).toBe(WINDOW.since);
    expect(out.offline[0].savedAt).toBe(NOW.toISOString());
  });
});

describe("A3.2 what a saved answer can prove", () => {
  const SOURCES: PeerSource[] = [
    { source: "claude:main", oldest: "2026-10-01T00:00:00.000Z", typedOldest: "2026-07-24T00:00:00.000Z" },
    { source: "claude:other", oldest: "2026-12-01T00:00:00.000Z", typedOldest: null },
    { source: "hermes:main", oldest: "2026-06-01T00:00:00.000Z", typedOldest: null },
  ];
  const dates = (rows: { source: string; oldest: string | null; typedOldest: string | null }[]) =>
    rows.map((s) => [s.source, s.oldest, s.typedOldest]);

  test("its since is later than the asked since -> oldest and typedOldest are not earlier than it", async () => {
    await fleet(peer([], SOURCES));
    const out = await fleet(down, WIDE);
    const want = [
      ["claude:main", WINDOW.since, WINDOW.since],
      ["claude:other", "2026-12-01T00:00:00.000Z", null],
      ["hermes:main", WINDOW.since, null],
    ];
    expect(dates(remote(out).sources)).toEqual(want);
    const r = await report(out, WIDE);
    expect(dates(r.sources)).toEqual(want);
  });

  for (const [name, window] of [["the same", WINDOW], ["a later", PAST]] as const) {
    test(`asked since = ${name} since -> the dates stay`, async () => {
      await fleet(peer([], SOURCES));
      const out = await fleet(down, window);
      expect(dates(remote(out).sources)).toEqual(SOURCES.map((s) => [s.source, s.oldest, s.typedOldest]));
    });
  }

  test("savedAt of a stale host = window.until of the saved answer", async () => {
    const then = new Date("2026-12-22T08:00:00.000Z");
    await fleet(peer([]), { since: WINDOW.since, until: then.toISOString() }, then);
    const out = await fleet(down);
    expect(out.offline[0].savedAt).toBe(then.toISOString());
    expect((await report(out)).hosts.find((h: { name: string }) => h.name === "bhd-main2")).toEqual({
      name: "bhd-main2", state: "stale", savedAt: then.toISOString(), error: "ssh: timed out",
    });
  });
});
