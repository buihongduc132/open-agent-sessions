import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDashConfig } from "../src/dash/config";

const prevPort = process.env.OAS_DASH_PORT;
const prevHost = process.env.OAS_DASH_HOST;
afterEach(() => {
  if (prevPort === undefined) delete process.env.OAS_DASH_PORT;
  else process.env.OAS_DASH_PORT = prevPort;
  if (prevHost === undefined) delete process.env.OAS_DASH_HOST;
  else process.env.OAS_DASH_HOST = prevHost;
});

describe("getDashConfig (T9, G12)", () => {
  test("defaults to 8797 / 127.0.0.1", () => {
    delete process.env.OAS_DASH_PORT;
    delete process.env.OAS_DASH_HOST;
    expect(getDashConfig()).toEqual({ port: 8797, host: "127.0.0.1" });
  });

  test("env overrides both values", () => {
    process.env.OAS_DASH_PORT = "9911";
    process.env.OAS_DASH_HOST = "0.0.0.0";
    expect(getDashConfig()).toEqual({ port: 9911, host: "0.0.0.0" });
  });

  test("invalid port throws an Error naming OAS_DASH_PORT", () => {
    process.env.OAS_DASH_PORT = "banana";
    let msg = "";
    try {
      getDashConfig();
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toContain("OAS_DASH_PORT");
    expect(msg).not.toContain("NOT_IMPLEMENTED");
  });

  test("out-of-range port throws naming OAS_DASH_PORT", () => {
    process.env.OAS_DASH_PORT = "70000";
    let msg = "";
    try {
      getDashConfig();
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toContain("OAS_DASH_PORT");
    expect(msg).not.toContain("NOT_IMPLEMENTED");
  });

  test("OAS_DASH_ env keys are read only in src/dash/config.ts", async () => {
    const files: string[] = [];
    for await (const f of new Bun.Glob("**/*.{ts,html,cjs,js}").scan({ cwd: join(import.meta.dir, "..", "src") })) files.push(f);
    const offenders = files.filter(
      (f) => f !== "dash/config.ts" && /process\.env\.OAS_DASH|env\[["']OAS_DASH/.test(readFileSync(join(import.meta.dir, "..", "src", f), "utf8")),
    );
    expect(offenders).toEqual([]);
    const own = readFileSync(join(import.meta.dir, "..", "src", "dash", "config.ts"), "utf8");
    expect(own).toContain("process.env.OAS_DASH_PORT");
    expect(own).toMatch(/OAS_DASH_PORT[\s\S]*throw|throw[\s\S]*OAS_DASH_PORT/);
    expect(/process\.env\.OAS_DASH_HOST/.test(own)).toBe(true);
    expect(own).not.toContain("NOT_IMPLEMENTED");
  });
});
