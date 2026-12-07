import { describe, expect, test } from "bun:test";
import { parseConfigText } from "../src/config/load";
import { validateConfig } from "../src/config/validate";
import { validateHosts, DEFAULT_HOST_TIMEOUT_S } from "../src/config/hosts";

const AGENTS = "agents:\n  - agent: pi\n    alias: pi\n    enabled: true\n";

describe("hosts config (oas-multi-machine T1)", () => {
  test("parses hosts with defaults (enabled true, timeout_s 120)", () => {
    const cfg = parseConfigText(
      `host_name: main4\nhosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/u/.oas/bin/oas\n${AGENTS}`,
    );
    expect(DEFAULT_HOST_TIMEOUT_S).toBe(120);
    expect(cfg.host_name).toBe("main4");
    expect(cfg.hosts).toEqual([
      { name: "main2", ssh: "bhd-main2", oas: "/home/u/.oas/bin/oas", enabled: true, timeout_s: 120 },
    ]);
    expect(cfg.agents.length).toBe(1);
  });

  test("explicit enabled and timeout_s are kept", () => {
    const cfg = parseConfigText(
      `hosts:\n  - name: a\n    ssh: sa\n    oas: /x/oas\n    enabled: false\n    timeout_s: 7\n${AGENTS}`,
    );
    expect(cfg.hosts).toEqual([{ name: "a", ssh: "sa", oas: "/x/oas", enabled: false, timeout_s: 7 }]);
  });

  test("config with only hosts (no agents key) still parses hosts", () => {
    const cfg = parseConfigText("hosts:\n  - name: a\n    ssh: sa\n    oas: /x/oas\n");
    expect(cfg.agents.length).toBeGreaterThan(0);
    expect(cfg.hosts?.[0].name).toBe("a");
  });

  test("absent hosts => Config.hosts undefined and key absent", () => {
    const cfg = parseConfigText(AGENTS);
    expect(cfg.hosts).toBeUndefined();
    expect("hosts" in cfg).toBe(false);
    expect("host_name" in cfg).toBe(false);
    expect(validateConfig({ agents: [], hosts: [] }).hosts).toBeUndefined();
    expect(validateHosts(undefined)).toBeUndefined();
  });

  test("rejects duplicate host name, naming the duplicate", () => {
    expect(() =>
      parseConfigText(
        `hosts:\n  - name: a\n    ssh: s\n    oas: /x\n  - name: a\n    ssh: t\n    oas: /y\n${AGENTS}`,
      ),
    ).toThrow(/hosts\[1\].*duplicate|duplicate.*"a"/s);
  });

  test('rejects name "local"', () => {
    expect(() => parseConfigText(`hosts:\n  - name: local\n    ssh: s\n    oas: /x\n${AGENTS}`)).toThrow(/hosts\[0\]/);
  });

  test("rejects name equal to host_name", () => {
    expect(() =>
      parseConfigText(`host_name: main4\nhosts:\n  - name: main4\n    ssh: s\n    oas: /x\n${AGENTS}`),
    ).toThrow(/hosts\[0\]/);
  });

  test("rejects empty ssh", () => {
    expect(() => parseConfigText(`hosts:\n  - name: a\n    ssh: ""\n    oas: /x\n${AGENTS}`)).toThrow(/hosts\[0\]/);
  });

  test("rejects empty and missing oas (oas is required)", () => {
    expect(() => parseConfigText(`hosts:\n  - name: a\n    ssh: s\n    oas: ""\n${AGENTS}`)).toThrow(/hosts\[0\]/);
    expect(() => parseConfigText(`hosts:\n  - name: a\n    ssh: s\n${AGENTS}`)).toThrow(/hosts\[0\]/);
  });

  test("rejects non-mapping entry, non-boolean enabled, non-positive timeout_s", () => {
    expect(() => validateHosts(["x"])).toThrow(/hosts\[0\]/);
    expect(() => validateHosts([{ name: "a", ssh: "s", oas: "/x", enabled: "yes" }])).toThrow(/hosts\[0\]/);
    expect(() => validateHosts([{ name: "a", ssh: "s", oas: "/x", timeout_s: 0 }])).toThrow(/hosts\[0\]/);
    expect(() => validateHosts([{ name: "a", ssh: "s", oas: "/x", timeout_s: -3 }])).toThrow(/hosts\[0\]/);
  });

  test("validateHosts: undefined and empty list => undefined; hostName arg is honoured", () => {
    expect(validateHosts(undefined)).toBeUndefined();
    expect(validateHosts([])).toBeUndefined();
    expect(() => validateHosts([{ name: "me", ssh: "s", oas: "/x" }], "me")).toThrow(/hosts\[0\]/);
  });

  test("rejects empty host_name", () => {
    expect(() => parseConfigText(`host_name: ""\n${AGENTS}`)).toThrow(/host_name/);
  });
});
