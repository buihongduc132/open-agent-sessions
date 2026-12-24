/** RED: ops/deploy/oas-hosts-config.sh accepts repeatable --peer groups (plan Task 5c). Local mode only, temp HOME. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmp, writeText } from "./fixtures";

const SCRIPT = join(import.meta.dir, "..", "..", "ops", "deploy", "oas-hosts-config.sh");
let home: string;
let done: () => void;
beforeEach(() => ({ root: home, done } = tmp()));
afterEach(() => done());

const group = (n: string) => ["--peer", n, "--peer-ssh", `bhd-${n}`, "--peer-oas", `/home/bhd/.oas/bin/${n}/oas`];
const block = (...names: string[]) =>
  ["# oas-hosts begin", "hosts:", ...names.flatMap((n) => [`  - name: ${n}`, `    ssh: bhd-${n}`, `    oas: /home/bhd/.oas/bin/${n}/oas`, "    enabled: true"]), "# oas-hosts end", ""].join("\n");
const config = () => readFileSync(join(home, ".config", "oas", "config.yaml"), "utf8");
function run(...names: string[]): void {
  const r = Bun.spawnSync(["bash", SCRIPT, ...names.flatMap(group)], { env: { ...process.env, HOME: home } });
  expect(r.stderr.toString()).toBe("");
  expect(r.exitCode).toBe(0);
}

describe("oas-hosts-config.sh repeatable --peer", () => {
  test("one group, then two groups: both peers end up in one managed block", () => {
    run("main4");
    expect(config()).toBe(block("main4"));
    run("main4", "pad1");
    expect(config()).toBe(block("main4", "pad1"));
  });

  test("repeat run with two groups is idempotent", () => {
    run("main4", "pad1");
    const first = config();
    run("main4", "pad1");
    expect(config()).toBe(first);
    expect(first).toBe(block("main4", "pad1"));
  });

  test("an existing single-block file is replaced, other keys kept", () => {
    const head = "host_name: main2\nagents: []\n";
    writeText(join(home, ".config", "oas", "config.yaml"), head + block("main4"));
    run("main4", "pad1");
    expect(config()).toBe(head + block("main4", "pad1"));
  });
});
