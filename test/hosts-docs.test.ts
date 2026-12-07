import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(dirname(import.meta.path as never), "..");

function section(md: string, heading: string): string {
  const start = md.indexOf(`\n${heading}\n`);
  if (start === -1) return "";
  const rest = md.slice(start + heading.length + 2);
  const next = rest.search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("multi-machine docs (oas-multi-machine T5) [D10]", () => {
  test("README `## Multi-machine` documents hosts, --host, --local-only, OAS_NO_HOSTS and the absolute oas: path", () => {
    const body = section(readFileSync(join(REPO, "README.md"), "utf8"), "## Multi-machine");
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain("hosts");
    expect(body).toContain("--host");
    expect(body).toContain("--local-only");
    expect(body).toContain("OAS_NO_HOSTS");
    expect(body).toMatch(/oas:\s*\/\S+/);
    expect(body.toLowerCase()).toContain("absolute");
  });

  test("README config example is a hosts: block with name/ssh/oas keys", () => {
    const body = section(readFileSync(join(REPO, "README.md"), "utf8"), "## Multi-machine");
    expect(body).toMatch(/hosts:\s*\n\s*- name:/);
    expect(body).toMatch(/ssh:/);
  });

  test("oas.config.yaml has a commented hosts: example", () => {
    const yaml = readFileSync(join(REPO, "oas.config.yaml"), "utf8");
    expect(yaml).toMatch(/^#\s*hosts:/m);
    expect(yaml).toMatch(/^#\s+- name:/m);
    expect(yaml).toMatch(/^#\s+oas:\s*\//m);
  });
});

describe("index-sync docs (oas-index-sync T8) [D10] [U2]", () => {
  const readme = () => readFileSync(join(REPO, "README.md"), "utf8");

  test("README documents oas sync, --fresh, the # oas-sync cron marker and the body-not-synced text", () => {
    const md = readme();
    expect(md).toContain("oas sync");
    expect(md).toContain("--fresh");
    expect(md).toContain("# oas-sync");
    expect(md).toContain("body lives on");
  });

  test("the index-sync notes sit inside the Multi-machine section", () => {
    const body = section(readme(), "## Multi-machine");
    expect(body).toContain("oas sync");
    expect(body).toContain("--fresh");
  });

  test("CHANGELOG mentions the index sync", () => {
    const md = readFileSync(join(REPO, "CHANGELOG.md"), "utf8");
    expect(md).toMatch(/oas sync/);
  });
});
