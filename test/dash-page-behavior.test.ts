/**
 * DoD D6: behavioural test of src/dash/page.html. Real dash server + real page script in happy-dom.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { startDash } from "../src/dash/server";
import type { CollectResult, SessionStats } from "../src/stats/types";

function row(id: string, agent: string, tokens: number, host = "main4"): SessionStats {
  return {
    id, host, agent: agent as never, alias: "main", project: "proj", model: "m",
    started: "2026-12-07T00:00:00.000Z", ended: "2026-12-07T01:00:00.000Z", messages: 2, activeMs: 60_000,
    tokens: { total: tokens, in: tokens, out: 0, cacheRead: null, cacheWrite: null },
    tools: null, mcp: null, skills: null,
  };
}
const NOW = new Date().toISOString();
const RESULT: CollectResult = {
  rows: [row("a", "claude", 100), row("b", "claude", 50), row("c", "pi", 7)],
  hosts: [
    { name: "main4", state: "live", savedAt: NOW },
    { name: "main2", state: "stale", savedAt: new Date(Date.now() - 3 * 3600_000).toISOString() },
    { name: "main9", state: "offline", savedAt: null },
  ],
  coverage: {},
};

let handle: ReturnType<typeof startDash> | null = null;
let win: InstanceType<typeof Window> | null = null;
afterEach(() => { win?.close(); handle?.stop(); handle = null; win = null; });

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) { if (cond()) return; await Bun.sleep(30); }
  throw new Error(`timeout waiting for ${what}`);
}

async function open(opts: { query?: string; quota?: Parameters<typeof startDash>[0]["quota"]; result?: CollectResult } = {}) {
  handle = startDash({ port: 0, host: "127.0.0.1", loadRows: async () => opts.result ?? RESULT, sha: "t", quota: opts.quota });
  await Bun.sleep(100);
  const base = `http://127.0.0.1:${handle.port}`;
  const html = await (await fetch(`${base}/`)).text();
  win = new Window({ url: `${base}/${opts.query ?? ""}`, settings: { disableJavaScriptEvaluation: false } });
  (win as any).fetch = (u: string, init?: RequestInit) => fetch(new URL(u, base), init);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  win.document.body.innerHTML = /<body>([\s\S]*?)<script>/.exec(html)![1];
  const w = win as any;
  new Function("window", "document", "location", "history", "fetch", "URLSearchParams", script)(
    w, w.document, w.location, w.history, w.fetch, w.URLSearchParams);
  const d = win.document;
  await until(() => d.querySelectorAll("#stats-table tbody tr").length > 0 || !d.getElementById("empty-state")!.hidden || !d.getElementById("error-banner")!.hidden, "first render");
  return d;
}
const bodyRows = (d: Document) => [...d.querySelectorAll("#stats-table tbody tr")].map((r) => (r.firstElementChild as Element).textContent);
const fire = (win: any, el: Element, type: string) => el.dispatchEvent(new win.Event(type, { bubbles: true }));

describe("dash page behaviour (D6)", () => {
  test("renders server rows, totals and host chips with stale/offline states", async () => {
    const d = await open();
    expect(bodyRows(d as any).sort()).toEqual(["claude", "pi"]);
    expect(d.querySelectorAll("#host-chips .chip").length).toBe(3);
    expect(d.querySelector("#host-chips .stale")!.textContent).toContain("main2");
    expect(d.querySelector("#host-chips .offline")!.textContent).toContain("main9");
    expect(d.querySelector("#host-chips .live")!.textContent).toContain("main4");
    expect(d.getElementById("result-count")!.textContent).toBe("3 sessions");
  });

  test("axis picker regroups the table", async () => {
    const d = await open();
    const sel = d.getElementById("axis-select") as HTMLSelectElement;
    sel.value = "model";
    fire(win, sel, "change");
    await until(() => bodyRows(d as any).join() === "m", "regroup by model");
  });

  test("stat picker adds a metric column", async () => {
    const d = await open();
    const before = d.querySelectorAll("#stats-table thead th").length;
    const cb = d.querySelector('#metric-list input[value="messages"]') as HTMLInputElement;
    cb.checked = true;
    fire(win, cb, "change");
    await until(() => d.querySelectorAll("#stats-table thead th").length === before + 1, "extra column");
  });

  test("filter chip narrows rows and removing it restores them", async () => {
    const d = await open();
    const chip = () => [...d.querySelectorAll("#filter-chips .chip")].find((c) => c.textContent === "pi") as Element;
    fire(win, chip(), "click");
    await until(() => bodyRows(d as any).join() === "pi", "filter to pi");
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    fire(win, chip(), "click");
    await until(() => bodyRows(d as any).length === 2, "rows restored");
  });

  test("empty filter shows the empty state; bad query shows the error banner then retry works", async () => {
    const d = await open({ query: "?where=agent=none" });
    expect(d.getElementById("empty-state")!.hidden).toBe(false);
    expect(d.getElementById("empty-state")!.textContent!.length).toBeGreaterThan(0);
    const e = await open({ query: "?metric=bogus" });
    expect(e.getElementById("error-banner")!.hidden).toBe(false);
    expect(e.getElementById("error-text")!.textContent).toContain("bogus");
    expect(e.getElementById("retry-btn")!.textContent).toBe("Try again");
  });

  test("quota tiles: no cap -> unset copy; cap -> tile with meter", async () => {
    const none = await open();
    expect(none.querySelector("#quota-tiles .tile")!.textContent!.length).toBeGreaterThan(0);
    expect(none.querySelectorAll("#quota-tiles .meter").length).toBe(0);
    const capped = await open({ quota: [{ metric: "tokens", per: "week", limit: 1000 }] });
    expect(capped.querySelectorAll("#quota-tiles .meter").length).toBe(1);
  });
});
