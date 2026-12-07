import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config";
import { withDefaultClaude } from "../src/stats/runtime";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
function home(...stores: string[]): string {
  const h = mkdtempSync(join(tmpdir(), "oas-rt-"));
  dirs.push(h);
  for (const s of stores) mkdirSync(join(h, s, "projects"), { recursive: true });
  return h;
}
const base = { agents: [{ agent: "opencode", alias: "default", enabled: true }] } as unknown as Config;
const claude = (c: Config) => c.agents.filter((a) => a.agent === "claude").map((a) => [a.alias, a.path]);

describe("withDefaultClaude (plan T7, D11)", () => {
  test("adds claude:main and claude:clipwx when both stores exist", () => {
    const h = home(".claude", ".claude-clipwx");
    expect(claude(withDefaultClaude(base, h))).toEqual([
      ["main", join(h, ".claude", "projects")],
      ["clipwx", join(h, ".claude-clipwx", "projects")],
    ]);
  });
  test("adds only the stores that exist", () => {
    const h = home(".claude-clipwx");
    expect(claude(withDefaultClaude(base, h))).toEqual([["clipwx", join(h, ".claude-clipwx", "projects")]]);
  });
  test("counts a symlinked clipwx projects dir once (same real path)", () => {
    const h = home(".claude");
    mkdirSync(join(h, ".claude-clipwx"));
    symlinkSync(join(h, ".claude", "projects"), join(h, ".claude-clipwx", "projects"));
    expect(claude(withDefaultClaude(base, h))).toEqual([["main", join(h, ".claude", "projects")]]);
  });
  test("leaves config untouched when it already has a claude entry or no store exists", () => {
    const own = { agents: [{ agent: "claude", alias: "x", enabled: true, path: "/p" }] } as unknown as Config;
    expect(withDefaultClaude(own, home(".claude"))).toBe(own);
    expect(withDefaultClaude(base, home())).toBe(base);
  });
});
