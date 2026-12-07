import { afterEach, describe, expect, test } from "bun:test";
import { startDash } from "../src/dash/server";
import type { CollectResult } from "../src/stats/types";

const RESULT: CollectResult = { rows: [], hosts: [], coverage: {} };
let handle: ReturnType<typeof startDash> | null = null;
afterEach(() => handle?.stop());

async function page(): Promise<{ status: number; type: string; html: string }> {
  handle = startDash({ port: 0, host: "127.0.0.1", loadRows: async () => RESULT, sha: "abc1234" });
  await Bun.sleep(100);
  const res = await fetch(`http://127.0.0.1:${handle.port}/`);
  return { status: res.status, type: res.headers.get("content-type") ?? "", html: await res.text() };
}

describe("GET / page (T11, C4)", () => {
  test("serves HTML 200 with the product title and linear style", async () => {
    const p = await page();
    expect(p.status).toBe(200);
    expect(p.type).toContain("text/html");
    expect(p.html).toContain("<title>OAS usage</title>");
    expect(p.html).toContain('data-style="linear"');
    expect(p.html).toContain("prefers-color-scheme");
  });

  test("DOM contract ids exist", async () => {
    const { html } = await page();
    for (const id of [
      "host-chips",
      "filter-chips",
      "axis-select",
      "axis2-select",
      "metric-list",
      "quota-tiles",
      "stats-table",
      "result-count",
      "error-banner",
      "empty-state",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  test("axis control is labelled; result count is a polite live region; error banner is an alert", async () => {
    const { html } = await page();
    expect(html).toContain('<label for="axis-select"');
    expect(html).toMatch(/id="result-count"[^>]*aria-live="polite"|aria-live="polite"[^>]*id="result-count"/);
    expect(html).toMatch(/id="error-banner"[^>]*role="alert"|role="alert"[^>]*id="error-banner"/);
    expect(html).toContain("Try again");
    expect(html).toContain("<h1");
    expect(html).toContain("OAS usage");
  });

  test("no external script sources; viewport meta present", async () => {
    const { html } = await page();
    expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
    expect(html).toContain('name="viewport"');
  });

  test("page calls /api/stats and scrolls tables in an overflow container", async () => {
    const { html } = await page();
    expect(html).toContain("/api/stats");
    expect(html).toContain("overflow-x");
  });
});
