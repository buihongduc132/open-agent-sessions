import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadStatsRuntime } from "../src/stats/runtime";

// Dashboard runs with cwd = repo: the repo config owns agents, the managed home block owns hosts.
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), "oas-rt-hosts-"));
  dirs.push(d);
  return d;
}
const HOME_HOSTS = "# oas-hosts begin\nhosts:\n  - name: bhd-main2\n    ssh: bhd-main2\n    oas: /home/x/.oas/bin/oas\n    enabled: true\n# oas-hosts end\n";
const CWD_AGENTS = "agents:\n  - agent: codex\n    alias: sessions\n    enabled: true\n    path: CODEX\n";
function setup(cwdText: string | null, homeText: string | null) {
  const cwd = dir();
  const home = dir();
  const codex = join(cwd, "codex-sessions");
  mkdirSync(codex);
  if (cwdText !== null) writeFileSync(join(cwd, "oas.config.yaml"), cwdText.replace("CODEX", codex));
  if (homeText !== null) {
    mkdirSync(join(home, ".config", "oas"), { recursive: true });
    writeFileSync(join(home, ".config", "oas", "config.yaml"), homeText);
  }
  return { cwd, home };
}
const hostNames = (c: { hosts?: { name: string }[] }) => (c.hosts ?? []).map((h) => h.name);
const agents = (c: { agents: { agent: string; alias: string }[] }) => c.agents.map((a) => `${a.agent}:${a.alias}`);

describe("loadStatsRuntime hosts from the home config", () => {
  test("cwd config without hosts: hosts come from the home managed block, agents stay from cwd", () => {
    const { cwd, home } = setup(CWD_AGENTS, HOME_HOSTS);
    const { config } = loadStatsRuntime(cwd, home);
    expect(hostNames(config)).toEqual(["bhd-main2"]);
    // codex no-regression: the cwd codex:sessions entry is kept, not replaced by default agents.
    expect(agents(config)).toEqual(["codex:sessions"]);
  });

  test("cwd hosts win: home hosts are not merged", () => {
    const own = CWD_AGENTS + "hosts:\n  - name: other\n    ssh: other\n    oas: /o/oas\n";
    const { cwd, home } = setup(own, HOME_HOSTS);
    expect(hostNames(loadStatsRuntime(cwd, home).config)).toEqual(["other"]);
  });

  test("no home config: no hosts", () => {
    const { cwd, home } = setup(CWD_AGENTS, null);
    expect(loadStatsRuntime(cwd, home).config.hosts).toBeUndefined();
  });

  test("no cwd config: home config is the only source (hosts + default agents)", () => {
    const { cwd, home } = setup(null, HOME_HOSTS);
    const { config } = loadStatsRuntime(cwd, home);
    expect(hostNames(config)).toEqual(["bhd-main2"]);
    expect(agents(config)).toContain("codex:codex");
  });

  test("unreadable home config fails loud", () => {
    const { cwd, home } = setup(CWD_AGENTS, "hosts: [");
    expect(() => loadStatsRuntime(cwd, home)).toThrow(/config\.yaml/);
  });
});
