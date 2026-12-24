/**
 * RED [U1][U3]: local collection and fleet pull. Module: src/uses/collect.ts. No ssh: `runRemote` is injected.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Config, HostEntry } from "../../src/config/types";
import type { CatalogEntry, UseEvent, UsesPayload } from "../../src/uses/types";
import { NOW, WINDOW, at, load, pick, sandbox, touch, use, writeJsonl, writeText } from "./fixtures";
import {
  CLAUDE_SID,
  claudeProjectDir,
  claudeUser,
  historyEntry,
  seedClaude,
  seedHermes,
  slackLinks,
  slashCommand,
} from "./stores";

let home: string;
let done: () => void;
beforeEach(() => ({ home, done } = sandbox()));
afterEach(() => done());

const local = async (window = WINDOW): Promise<UsesPayload> => (await load("uses/collect")).collectLocalUses(home, "bhd-main4", window);
const ledgerFile = () => join(home, ".local", "share", "oas", "uses.sqlite");
const spbPlan: CatalogEntry = {
  kind: "cmd", name: "spb-plan", description: "d", family: null, legacy: false, addedAt: "2026-09-01T00:00:00.000Z",
  formerNames: [], path: "/nonexistent-oas/spb-plan.md",
};

/** One claude session whose only use is `/spb-plan` typed on 2026-11-20. Returns the transcript path. */
function oldTypedSession(): string {
  const file = writeJsonl(join(claudeProjectDir(join(home, ".claude", "projects")), "s-c2.jsonl"), [
    claudeUser("s-c2", "2026-11-20T09:00:00.000Z", slashCommand("spb-plan")),
  ]);
  return touch(file, "2026-11-20T09:00:00.000Z");
}

async function statusOf(p: UsesPayload) {
  const { buildSkillsReport } = await load("uses/report");
  const r = buildSkillsReport({ payloads: [p], offline: [], catalog: [spbPlan], window: WINDOW, generatedAt: NOW.toISOString() });
  return [r.items[0].status, r.items[0].sessions];
}

describe("collectLocalUses", () => {
  test("every store of the home, host stamped, sources, Slack links, private ledger", async () => {
    seedClaude(home);
    seedHermes(home);
    slackLinks(home, [[CLAUDE_SID, "C1", "111.1"]]);
    const p = await local();
    expect(p.host).toBe("bhd-main4");
    expect(p.window).toEqual(WINDOW);
    expect(p.events.length).toBe(10);
    expect([...new Set(p.events.map((e) => e.host))]).toEqual(["bhd-main4"]);
    expect(p.links).toEqual([[CLAUDE_SID, "C1:111.1"]]);
    const sources = [...p.sources].sort((a, b) => a.source.localeCompare(b.source));
    expect(sources.map((s) => [s.host, s.source, s.events, s.failed])).toEqual([
      ["bhd-main4", "claude:clipwx", 5, null],
      ["bhd-main4", "hermes:hermes-coder", 5, null],
    ]);
    for (const s of sources) expect(Date.parse(s.oldest!)).toBeLessThanOrEqual(Date.parse(at(0)));
    expect(existsSync(ledgerFile())).toBe(true);
    expect(statSync(ledgerFile()).mode & 0o777).toBe(0o600);

    expect(pick((await local()).events)).toEqual(pick(p.events));
  });

  test("events outside the window are left out", async () => {
    seedClaude(home);
    const p = await local({ since: at(2), until: at(3) });
    expect(pick(p.events).map((e) => e.name)).toEqual(["debugging", "abw"]);
    expect(p.sources[0].events).toBe(2);
  });

  test("an empty home -> nothing", async () => {
    const p = await local();
    expect(p.events).toEqual([]);
    expect(p.sources).toEqual([]);
    expect(p.links).toEqual([]);
  });

  test("a broken store is a failed source; the others are read", async () => {
    seedClaude(home);
    writeText(join(home, ".hermes", "state.db"), "this is not a sqlite database ".repeat(20));
    const p = await local();
    expect(p.events.length).toBe(5);
    const bad = p.sources.find((s) => s.source === "hermes:main")!;
    expect(typeof bad.failed).toBe("string");
    expect(bad.events).toBe(0);
    expect(p.sources.find((s) => s.source === "claude:clipwx")!.failed).toBeNull();
  });

  test("C2: typed on 2026-11-20, transcript deleted -> still rare, not never", async () => {
    const file = oldTypedSession();
    expect((await local()).events.length).toBe(1);
    unlinkSync(file);
    const p = await local();
    expect(pick(p.events).map((e) => [e.sessionId, e.name, e.how])).toEqual([["s-c2", "spb-plan", "typed"]]);
    expect(Date.parse(p.sources[0].oldest!)).toBeLessThanOrEqual(Date.parse("2026-11-20T09:00:00.000Z"));
    expect(await statusOf(p)).toEqual(["rare", 1]);
  });

  test("C2: the transcript was deleted before the first run -> history.jsonl gives the use", async () => {
    writeJsonl(join(home, ".claude", "history.jsonl"), [historyEntry("s-gone", "2026-11-20T09:00:00.000Z", "/spb-plan now")]);
    writeText(join(home, ".claude", "projects", ".keep"), "");
    expect(await statusOf(await local())).toEqual(["rare", 1]);
  });

  test("history.jsonl shared by 2 claude stores (symlink) is read once", async () => {
    const history = writeJsonl(join(home, ".claude", "history.jsonl"), [historyEntry("s-gone", at(0), "/spb-plan now")]);
    writeText(join(home, ".claude", "projects", ".keep"), "");
    writeText(join(home, ".claude-clipwx", "projects", ".keep"), "");
    symlinkSync(history, join(home, ".claude-clipwx", "history.jsonl"));
    expect((await local()).events.map((e) => e.sessionId)).toEqual(["s-gone"]);
  });
});

const host = (name: string, enabled = true): HostEntry => ({ name, ssh: name, oas: `/x/${name}/oas`, enabled, timeout_s: 5 }) as HostEntry;
const fleetConfig = (...hosts: HostEntry[]) => ({ agents: [], host_name: "bhd-main4", hosts }) as unknown as Config;
const remotePayload = (over: Partial<UseEvent> = {}): UsesPayload => ({
  host: "calls-itself-something-else",
  window: WINDOW,
  events: [use({ host: "calls-itself-something-else", agent: "pi", sessionId: "r1", ...over })],
  sources: [{ host: "calls-itself-something-else", source: "pi:main", oldest: at(0), typedOldest: null, events: 1, failed: null }],
  links: [["r1", "C9:9.9"]],
});

type Run = (h: HostEntry, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
const answers: Run = async () => ({ exitCode: 0, stdout: JSON.stringify(remotePayload()), stderr: "" });
const fleet = async (config: Config, runRemote: Run) => (await load("uses/collect")).collectFleetUses(config, home, WINDOW, { runRemote, now: NOW });
const saved = (name: string) => join(home, ".cache", "oas", "uses", `${name}.json`);
const hostNames = (payloads: UsesPayload[]) => payloads.map((p) => p.host);

describe("collectFleetUses", () => {
  test("local first, exact remote args, rows restamped, good payload saved 0600, disabled host skipped", async () => {
    seedClaude(home);
    const calls: [string, string[]][] = [];
    const out = await fleet(fleetConfig(host("bhd-main2"), host("bhd-off", false)), async (h, args) => {
      calls.push([h.name, args]);
      return answers(h, args);
    });
    expect(calls).toEqual([["bhd-main2", ["skills", "--local-only", "--format", "events", "--since", WINDOW.since, "--until", WINDOW.until]]]);
    expect(hostNames(out.payloads)).toEqual(["bhd-main4", "bhd-main2"]);
    expect(out.payloads[0].events.length).toBe(5);
    expect(out.payloads[1].events.map((e: UseEvent) => [e.host, e.sessionId])).toEqual([["bhd-main2", "r1"]]);
    expect(out.payloads[1].sources[0].host).toBe("bhd-main2");
    expect(out.payloads[1].links).toEqual([["r1", "C9:9.9"]]);
    expect(out.offline).toEqual([]);
    expect(statSync(saved("bhd-main2")).mode & 0o777).toBe(0o600);
  });

  const failures: [string, Run][] = [
    ["ssh exit 255", async () => ({ exitCode: 255, stdout: "", stderr: "ssh: connect to host: timed out\n" })],
    ["old oas, unknown command", async () => ({ exitCode: 1, stdout: "", stderr: "Error: unknown command: skills\n" })],
    ["old oas, help text with exit 0", async () => ({ exitCode: 0, stdout: "Usage: oas <command>\n", stderr: "" })],
    ["JSON that is no payload", async () => ({ exitCode: 0, stdout: "{\"ok\":true}", stderr: "" })],
    ["runner throws", async () => Promise.reject(new Error("spawn failed"))],
  ];

  for (const [name, run] of failures) {
    test(`${name}: no saved payload -> offline`, async () => {
      const out = await fleet(fleetConfig(host("bhd-main2")), run);
      expect(hostNames(out.payloads)).toEqual(["bhd-main4"]);
      expect(out.offline.map((o: { name: string }) => o.name)).toEqual(["bhd-main2"]);
      expect(out.offline[0].error).not.toBe("");
      expect(out.offline[0].savedAt).toBeUndefined();
      expect(existsSync(saved("bhd-main2"))).toBe(false);
    });

    test(`${name}: saved payload -> used, stale with savedAt`, async () => {
      const config = fleetConfig(host("bhd-main2"));
      await fleet(config, answers);
      const out = await fleet(config, run);
      expect(hostNames(out.payloads)).toEqual(["bhd-main4", "bhd-main2"]);
      expect(out.payloads[1].events.map((e: UseEvent) => [e.host, e.sessionId])).toEqual([["bhd-main2", "r1"]]);
      expect(out.offline.map((o: { name: string }) => o.name)).toEqual(["bhd-main2"]);
      expect(out.offline[0].savedAt).toBe(WINDOW.until); // A3.2: window.until of the saved payload

      const { buildSkillsReport } = await load("uses/report");
      const report = buildSkillsReport({ ...out, catalog: [spbPlan], window: WINDOW, generatedAt: NOW.toISOString() });
      expect(report.hosts.find((h: { name: string }) => h.name === "bhd-main2").state).toBe("stale");
      expect(report.items[0].sessions).toBe(1);
    });
  }

  test("one machine down does not stop the others", async () => {
    const out = await fleet(fleetConfig(host("bhd-pad1"), host("bhd-main2")), async (h, args) =>
      h.name === "bhd-pad1" ? { exitCode: 255, stdout: "", stderr: "down" } : answers(h, args),
    );
    expect(hostNames(out.payloads)).toEqual(["bhd-main4", "bhd-main2"]);
    expect(out.offline.map((o: { name: string }) => o.name)).toEqual(["bhd-pad1"]);
  });
});
