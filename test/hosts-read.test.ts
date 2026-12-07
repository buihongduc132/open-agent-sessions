import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config/types";
import { runRemoteSession } from "../src/cli/multi-host";
import { runCLI, setupMultiHost, type MultiHostEnv } from "./helpers/run-cli";

let fx: MultiHostEnv | undefined;
afterEach(() => {
  if (fx) rmSync(fx.work, { recursive: true, force: true });
  fx = undefined;
});

function make(opts?: Parameters<typeof setupMultiHost>[0]): MultiHostEnv {
  fx = setupMultiHost(opts ?? { local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z", title: "local transcript" }] });
  fx.setRemote("REMOTE TRANSCRIPT main2 line\n");
  return fx;
}

function oas(f: MultiHostEnv, args: string[], extraEnv: Record<string, string> = {}) {
  return runCLI(args, 20000, { cwd: f.work, env: { ...f.env, ...extraEnv } });
}

function calls(f: MultiHostEnv): string[] {
  if (!existsSync(f.sshLog)) return [];
  return readFileSync(f.sshLog, "utf8").split("--END--\n").filter((c) => c.trim());
}

describe("oas session read --host (bin level)", () => {
  test("read --host main2 passes argv over ssh and prints remote stdout [D4]", async () => {
    const f = make();
    const r = await oas(f, ["session", "read", "rem-1", "--host", "main2"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("REMOTE TRANSCRIPT main2 line\n");
    const c = calls(f);
    expect(c.length).toBe(1);
    expect(c[0]).toContain("bhd-main2");
    expect(c[0]).toContain("/home/fake/.oas/bin/oas");
    expect(c[0]).toContain("--local-only");
    const cmd = c[0].split("\n").find((l) => l.includes("/home/fake/.oas/bin/oas")) ?? "";
    expect(cmd).toContain("'session' 'read'");
    expect(cmd).toContain("'rem-1'");
    expect(cmd).not.toContain("--host");
  });

  test("remote exit code and stderr stream through", async () => {
    const f = make();
    const r = await oas(f, ["session", "read", "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "exit1" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("remote failure");
  });

  test("detail --host main2 passthrough uses `session detail`", async () => {
    const f = make();
    const r = await oas(f, ["session", "detail", "rem-1", "--host", "main2"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("REMOTE TRANSCRIPT main2 line\n");
    const cmd = calls(f)[0].split("\n").find((l) => l.includes("/home/fake/.oas/bin/oas")) ?? "";
    expect(cmd).toContain("'session' 'detail'");
    expect(cmd).toContain("--local-only");
  });

  test("--host unknown => exit 1, stderr lists host names, no ssh [C12]", async () => {
    const f = make();
    const r = await oas(f, ["session", "read", "rem-1", "--host", "nope"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('unknown host "nope"; configured hosts: main2');
    expect(calls(f).length).toBe(0);
  });

  test("--host local reads locally, no ssh", async () => {
    const f = make();
    const r = await oas(f, ["session", "read", "loc-1", "--host", "local"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("local transcript");
    expect(calls(f).length).toBe(0);
    // control: the remote branch is live for --host main2
    const rr = await oas(f, ["session", "read", "loc-1", "--host", "main2"]);
    expect(rr.stdout).toContain("REMOTE TRANSCRIPT");
  });

  test("injection-safe id: `x'; touch ... #` stays one quoted arg [C1]", async () => {
    const f = make();
    const marker = join(tmpdir(), `oas-x-${Math.random().toString(36).slice(2)}`);
    const id = `x'; touch ${marker} #`;
    await oas(f, ["session", "read", id, "--host", "main2"]);
    const cmd = calls(f)[0].split("\n").find((l) => l.includes("/home/fake/.oas/bin/oas")) ?? "";
    expect(cmd).toContain(`'x'\\''; touch ${marker} #'`);
    expect(existsSync(marker)).toBe(false);
  });

  test("local miss, no --host, hosts configured => stderr `id not on local; try --host main2`, exit 1 [C10]", async () => {
    const f = make();
    const r = await oas(f, ["session", "read", "only-remote-id"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("id not on local; try --host main2");
    expect(calls(f).length).toBe(0);
  });

  test("local miss on detail also hints [C10]", async () => {
    const f = make();
    const r = await oas(f, ["session", "detail", "only-remote-id"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("id not on local; try --host main2");
  });

  test("no hosts configured => not-found text unchanged, no hint [C10]", async () => {
    const f = make({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }], withHosts: false });
    const r = await oas(f, ["session", "read", "only-remote-id"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Session not found: only-remote-id");
    expect(r.stderr).not.toContain("try --host");
    // control: with hosts configured the hint appears
    const g = setupMultiHost({ local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }] });
    try {
      const rr = await runCLI(["session", "read", "only-remote-id"], 20000, { cwd: g.work, env: g.env });
      expect(rr.stderr).toContain("try --host main2");
    } finally {
      rmSync(g.work, { recursive: true, force: true });
    }
  });

  test("top-level `read` shim honours --host", async () => {
    const f = make();
    const r = await oas(f, ["read", "rem-1", "--host", "main2"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("REMOTE TRANSCRIPT main2 line\n");
  });
});

describe("body not synced message (oas-index-sync T6) [U2] [C7]", () => {
  const MSG = "session body lives on main2, not synced (host unreachable)";

  test("ssh unreachable (255) on read and detail: exit 1, stderr names host + reason, stdout empty", async () => {
    const f = make();
    for (const sub of ["read", "detail"]) {
      const r = await oas(f, ["session", sub, "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "down" });
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(MSG);
      expect(r.stdout).toBe("");
    }
  });

  test("timeout (124) gives the same text", async () => {
    const f = make({
      local: [{ id: "loc-1", ts: "2026-03-03T00:00:00.000Z" }],
      hostsYaml: "hosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/fake/.oas/bin/oas\n    timeout_s: 1\n",
    });
    const r = await oas(f, ["session", "read", "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "hang" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(MSG);
  }, 20000);

  test("remote real error output passes through unchanged (no body-not-synced text)", async () => {
    const f = make();
    const down = await oas(f, ["session", "read", "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "down" });
    expect(down.stderr).toContain(MSG); // control: the new branch is live
    const r = await oas(f, ["session", "read", "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "exit1" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("remote failure");
    expect(r.stderr).not.toContain("session body lives on");
    const nf = await oas(f, ["session", "read", "rem-1", "--host", "main2"], { FAKE_SSH_MODE: "exit127" });
    expect(nf.exitCode).toBe(127);
    expect(nf.stderr).toContain("command not found");
    expect(nf.stderr).not.toContain("session body lives on");
  });
});

describe("runRemoteSession (unit)", () => {
  const cfg: Config = {
    agents: [],
    hosts: [{ name: "main2", ssh: "bhd-main2", oas: "/home/fake/.oas/bin/oas", enabled: true, timeout_s: 120 }],
  };

  test("passthrough stdout/exit code; unknown host => exit 1 + message", async () => {
    const f = make();
    const savedPath = process.env.PATH;
    const saved = { l: process.env.FAKE_SSH_LOG, m: process.env.FAKE_SSH_MODE, s: process.env.FAKE_SSH_STDOUT_FILE };
    Object.assign(process.env, { PATH: f.env.PATH, FAKE_SSH_LOG: f.sshLog, FAKE_SSH_MODE: "ok", FAKE_SSH_STDOUT_FILE: f.env.FAKE_SSH_STDOUT_FILE });
    try {
      const ok = await runRemoteSession("read", ["rem-1"], cfg, "main2");
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toBe("REMOTE TRANSCRIPT main2 line\n");
      const bad = await runRemoteSession("read", ["rem-1"], cfg, "nope");
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain('unknown host "nope"; configured hosts: main2');
    } finally {
      process.env.PATH = savedPath;
      for (const [k, v] of [["FAKE_SSH_LOG", saved.l], ["FAKE_SSH_MODE", saved.m], ["FAKE_SSH_STDOUT_FILE", saved.s]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
