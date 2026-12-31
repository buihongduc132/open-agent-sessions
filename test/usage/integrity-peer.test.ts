// OAS-6 G5. Reject malformed data before restamping or reading a peer's shared store.
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Config } from "../../src/config/types";
import { collectFleetUsage } from "../../src/usage/collect";
import { buildUsageReport } from "../../src/usage/rollup";
import type { UsagePayload } from "../../src/usage/types";
import { OUT, PRICES, SECRET, WINDOW, amt, captureStderr, ev, hermesDb, IN_S, payload, src, tmp } from "./fixtures";

function legacy() {
  return payload("original", {
    window: { ...WINDOW },
    events: [ev({ host: "original", input: 9, requestId: "remote" })],
    sources: [src("original", "claude:main", { raw: amt(1, 9), shipped: amt(1, 9) })],
    requestSessions: ["claude|s1"],
  });
}

const corrupt: Record<string, (p: UsagePayload) => void> = {
  "wrong since": p => { p.window.since = OUT; },
  "wrong until": p => { p.window.until = p.window.since; },
  "empty inventory": p => { p.sources = []; p.events = []; p.requestSessions = []; },
  "unlisted source": p => { p.events[0].alias = "other"; },
  "duplicate source": p => { p.sources.push(p.sources[0]); },
  "missing bucket": p => { Reflect.deleteProperty(p.sources[0], "undated"); },
  "negative counter": p => { p.events[0].output = -1; p.events[0].input = 10; },
  "non-numeric counter": p => { Object.assign(p.events[0], { input: "9" }); },
  "invalid project": p => { Object.assign(p.events[0], { project: { name: SECRET } }); },
  "invalid timestamp": p => { p.events[0].ts = "invalid"; },
  "out-of-window request": p => { p.events[0].ts = OUT; },
  "empty session": p => { p.events[0].sessionId = ""; },
  "invalid granularity": p => { Object.assign(p.events[0], { granularity: "day" }); },
  "malformed link": p => { Object.assign(p, { links: [[SECRET]] }); },
  "invalid request session": p => { Object.assign(p, { requestSessions: [42] }); },
  "negative ledger count": p => { p.ledgerFiles = -1; },
  "fractional event count": p => { p.sources[0].raw.events = p.sources[0].shipped.events = 1.5; },
  "wrong raw total": p => { p.sources[0].raw.tokens++; },
  "wrong shipped count": p => { p.sources[0].raw.events = p.sources[0].shipped.events = 2; },
  "wrong shipped tokens": p => { p.events[0].input++; },
  "wrong shipped cost": p => { p.events[0].measuredUsd = 1; },
  "wrong source subtotals with correct fleet total": p => {
    p.sources[0].raw.tokens = p.sources[0].shipped.tokens = 5;
    p.sources.push(src("original", "claude:second", { raw: amt(1, 9), shipped: amt(1, 9) }));
    p.events.push(ev({ host: "original", alias: "second", input: 5, requestId: "second" }));
  },
};

for (const [reason, mutate] of Object.entries(corrupt)) {
  test("reject " + reason + " and retain local plus legacy peer", async () => {
    const { root, done } = tmp();
    const cap = captureStderr();
    const previous = process.env.OAS_NO_HOSTS;
    delete process.env.OAS_NO_HOSTS;
    try {
      const bad = legacy();
      mutate(bad);
      if (reason === "wrong since") {
        const db = hermesDb(join(root, "state.db"), [{ id: "adopted", started: IN_S, input: 99, output: 0 }]);
        bad.sources.push(src("original", "hermes:shared", { netPath: db, failed: "not read" }));
      }
      const config = { agents: [], host_name: "local", hosts: ["bad", "old"].map(name =>
        ({ name, enabled: true, ssh: name, oas: "oas", timeout_s: 5 })) } as Config;
      const fleet = await collectFleetUsage(config, { adapters: [{
        agent: "claude", alias: "main", version: "1", listSessions: async () => [],
        getUsage: () => ({ events: [ev({ input: 3, requestId: "local", sessionId: "here" })],
          requestSessions: ["claude|here"], source: src("", "claude:main", { raw: amt(1, 3), shipped: amt(1, 3) }) }),
      }] }, WINDOW, { stateDir: join(root, "empty"), quotaPath: join(root, "missing"),
        runRemote: async h => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(h.name === "bad" ? bad : legacy()) }),
      });
      expect(fleet.payloads[0].sources.map(s => s.source)).toEqual(["claude:main"]);
      expect(fleet.offline.map(h => h.name)).toEqual(["bad"]);
      expect(fleet.payloads.map(p => p.host)).toEqual(["local", "old"]);
      expect(JSON.stringify([cap.lines, fleet]).includes(SECRET)).toBeFalse();
      const r = buildUsageReport({ ...fleet, window: WINDOW, generatedAt: WINDOW.until,
        groupBy: ["host"], board: null, boardPath: "", prices: PRICES });
      expect(r.groups.map(g => [g.key.host, g.tokens.total])).toEqual([["old", 9], ["local", 3]]);
      expect(r.reconcile).toMatchObject({ ok: true, complete: false, failedSources: ["bad"] });
    } finally {
      if (previous === undefined) delete process.env.OAS_NO_HOSTS;
      else process.env.OAS_NO_HOSTS = previous;
      cap.stop();
      done();
    }
  });
}
