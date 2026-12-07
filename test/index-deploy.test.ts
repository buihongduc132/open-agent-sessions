import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { loadConfigFromFile } from "../src/config";
import { DEFAULT_HOST_TIMEOUT_S } from "../src/config/hosts";
import { makeFakeSsh, runCLI } from "./helpers/run-cli";

/** oas-index-sync T7: deploy scripts (hosts config block + cron schedule), tested through PATH shims. */
const REPO = resolve(dirname(import.meta.path as never), "..");
const HOSTS_CFG = join(REPO, "ops/deploy/oas-hosts-config.sh");
const SCHEDULE = join(REPO, "ops/deploy/oas-sync-schedule.sh");
const OAS_HOST = join(REPO, "ops/deploy/oas-host.sh");
const BEGIN = "# oas-hosts begin";
const END = "# oas-hosts end";

let work: string;
let home: string; // local HOME
let remoteHome: string; // HOME seen by the fake ssh target
let shimDir: string; // crontab + ssh
let bunDir: string; // bun shim only
let oasDir: string; // oas shim only
let oasLog: string;
let sshLog: string;

function write(path: string, body: string, mode = 0o755): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, mode);
}

/** crontab shim: state in $HOME/.fake-crontab; every install logs the mode of $HOME/.cache/oas at that moment. */
const CRONTAB = `#!/usr/bin/env bash
f="$HOME/.fake-crontab"
log() { echo "install dirmode=$(stat -c %a "$HOME/.cache/oas" 2>/dev/null || echo missing)" >> "$HOME/.fake-crontab.log"; }
case "\${1:-}" in
  -l) if [ -f "$f" ]; then cat "$f"; else echo "no crontab for $(id -un)" >&2; exit 1; fi ;;
  -) log; cat > "$f" ;;
  *) if [ -f "\${1:-}" ]; then log; cp "$1" "$f"; else echo "bad crontab args: $*" >&2; exit 2; fi ;;
esac
`;

/** ssh shim: logs argv, then RUNS the remote command locally with HOME=$FAKE_REMOTE_HOME (stdin passed through). */
const SSH_EXEC = `#!/usr/bin/env bash
{ printf '%s\\n' "$@"; echo "--END--"; } >> "$FAKE_SSH_LOG"
while [ "\${1:-}" = "-o" ]; do shift 2; done
shift
exec env HOME="$FAKE_REMOTE_HOME" bash -c "$*"
`;

const BUN = `#!/usr/bin/env bash
echo "1.2.3"
`;

/** oas shim: logs the call; proves bun is on PATH; optional sleep to hold the lock. */
const OAS = `#!/usr/bin/env bash
echo "start $*" >> "$FAKE_OAS_LOG"
bun --version > /dev/null || exit 9
if [ -n "\${FAKE_OAS_SLEEP:-}" ]; then sleep "$FAKE_OAS_SLEEP"; fi
echo "done $*" >> "$FAKE_OAS_LOG"
`;

function basePath(withBun = true): string {
  return [shimDir, oasDir, ...(withBun ? [bunDir] : []), "/usr/bin", "/bin"].join(":");
}

function env(extra: Record<string, string> = {}, withBun = true): Record<string, string> {
  return {
    PATH: basePath(withBun),
    HOME: home,
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_SSH_LOG: sshLog,
    FAKE_OAS_LOG: oasLog,
    ...extra,
  };
}

function sh(script: string, args: string[], extra: Record<string, string> = {}, withBun = true) {
  return spawnSync("/bin/bash", [script, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000, env: env(extra, withBun) });
}

const cronFile = (h: string) => join(h, ".fake-crontab");
const cron = (h: string) => (existsSync(cronFile(h)) ? readFileSync(cronFile(h), "utf8") : "");
const markerLines = (h: string) => cron(h).split("\n").filter((l) => l.includes("# oas-sync"));
const cfgPath = (h: string) => join(h, ".config/oas/config.yaml");
const peerArgs = ["--peer", "main2", "--peer-ssh", "bhd-main2", "--peer-oas", "/home/fake/.oas/bin/oas"];
const count = (text: string, needle: string) => text.split(needle).length - 1;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "oas-idep-"));
  home = join(work, "home");
  remoteHome = join(work, "remote");
  mkdirSync(home, { recursive: true });
  mkdirSync(remoteHome, { recursive: true });
  shimDir = join(work, "shim");
  bunDir = join(work, "bunbin");
  oasDir = join(work, "oasbin");
  write(join(shimDir, "crontab"), CRONTAB);
  write(join(shimDir, "ssh"), SSH_EXEC);
  write(join(bunDir, "bun"), BUN);
  write(join(oasDir, "oas"), OAS);
  oasLog = join(work, "oas.log");
  sshLog = join(work, "ssh.log");
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("oas-hosts-config.sh (oas-index-sync T7) [C23][C24][D16]", () => {
  test("fresh HOME gets config.yaml mode 0600, dir 0700, one begin/end block with the peer", () => {
    const r = sh(HOSTS_CFG, peerArgs);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    expect(statSync(cfgPath(home)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(cfgPath(home))).mode & 0o777).toBe(0o700);
    const text = readFileSync(cfgPath(home), "utf8");
    expect(count(text, BEGIN)).toBe(1);
    expect(count(text, END)).toBe(1);
    const block = text.slice(text.indexOf(BEGIN), text.indexOf(END));
    expect(block).toContain("hosts:");
    expect(block).toContain("name: main2");
    expect(block).toContain("ssh: bhd-main2");
    expect(block).toContain("oas: /home/fake/.oas/bin/oas");
  });

  test("run twice leaves exactly one block", () => {
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const once = readFileSync(cfgPath(home), "utf8");
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const twice = readFileSync(cfgPath(home), "utf8");
    expect(count(twice, BEGIN)).toBe(1);
    expect(count(twice, END)).toBe(1);
    expect(count(twice, "name: main2")).toBe(1);
    expect(twice).toBe(once);
  });

  test("managed block has no timeout_s (code default is the one source); stale 120 block is rewritten", () => {
    mkdirSync(dirname(cfgPath(home)), { recursive: true });
    writeFileSync(
      cfgPath(home),
      `${BEGIN}\nhosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/fake/.oas/bin/oas\n    enabled: true\n    timeout_s: 120\n${END}\n`,
    );
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const text = readFileSync(cfgPath(home), "utf8");
    expect(text).not.toContain("timeout_s");
    expect(count(text, BEGIN)).toBe(1);
    expect(loadConfigFromFile(cfgPath(home)).hosts[0].timeout_s).toBe(DEFAULT_HOST_TIMEOUT_S);
  });

  test("existing unrelated keys (host_name) are preserved", () => {
    mkdirSync(dirname(cfgPath(home)), { recursive: true });
    writeFileSync(cfgPath(home), "host_name: main4\nagents:\n  - agent: pi\n    alias: pi\n    enabled: true\n");
    const r = sh(HOSTS_CFG, peerArgs);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    const text = readFileSync(cfgPath(home), "utf8");
    expect(text).toContain("host_name: main4");
    expect(text).toContain("agent: pi");
    expect(count(text, BEGIN)).toBe(1);
  });

  test("user agents list is untouched by the script; run twice -> one block, same file", () => {
    mkdirSync(dirname(cfgPath(home)), { recursive: true });
    const agents = "agents:\n  - agent: pi\n    alias: pi\n    enabled: true\n  - agent: grok\n    alias: grok\n    enabled: true\n";
    writeFileSync(cfgPath(home), agents);
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const once = readFileSync(cfgPath(home), "utf8");
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const twice = readFileSync(cfgPath(home), "utf8");
    expect(twice).toBe(once);
    expect(twice.startsWith(agents)).toBe(true);
    expect(count(twice, BEGIN)).toBe(1);
    expect(loadConfigFromFile(cfgPath(home)).agents.map((a) => a.agent).sort()).toEqual(["grok", "pi"]);
  });

  test("hosts-only file written by the script still discovers agents; explicit agents: [] stays empty", () => {
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const cfg = loadConfigFromFile(cfgPath(home));
    expect(cfg.agentsDefaulted).toBe(true);
    expect(cfg.agents.map((a) => a.agent)).toEqual(expect.arrayContaining(["opencode", "hermes", "pi"]));
    writeFileSync(cfgPath(home), `agents: []\n${readFileSync(cfgPath(home), "utf8")}`);
    expect(loadConfigFromFile(cfgPath(home)).agents).toEqual([]);
  });

  test("CLI with hosts-only HOME config in a bare cwd knows the default agents", async () => {
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const cwd = join(work, "barecwd");
    mkdirSync(cwd, { recursive: true });
    const r = await runCLI(["session", "list", "--local-only", "--all", "--format", "json", "--agent", "hermes"], 20000, {
      cwd,
      env: { HOME: home },
    });
    expect(r.stderr).not.toContain("Unknown agent");
  });

  test("a hosts: key outside the block leaves the file byte-identical, prints the message, exit 0", () => {
    mkdirSync(dirname(cfgPath(home)), { recursive: true });
    const own = "host_name: main4\nhosts:\n  - name: mine\n    ssh: mine-ssh\n    oas: /x/oas\n";
    writeFileSync(cfgPath(home), own);
    const r = sh(HOSTS_CFG, peerArgs);
    expect(r.status).toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain("hosts: already configured, left untouched");
    expect(readFileSync(cfgPath(home), "utf8")).toBe(own);
  });

  test("loadConfigFromFile parses hosts[0] name, ssh and oas from the written file", () => {
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const cfg = loadConfigFromFile(cfgPath(home)) as unknown as { hosts?: Array<Record<string, unknown>> };
    expect(cfg.hosts?.[0]?.name).toBe("main2");
    expect(cfg.hosts?.[0]?.ssh).toBe("bhd-main2");
    expect(cfg.hosts?.[0]?.oas).toBe("/home/fake/.oas/bin/oas");
  });

  test("oas sync with that config does not print 'no hosts configured' and syncs the peer", async () => {
    expect(sh(HOSTS_CFG, peerArgs).status).toBe(0);
    const bin = makeFakeSsh(join(work, "fakebin"));
    const body = join(work, "remote.json");
    writeFileSync(body, "[]");
    const cwd = join(work, "emptycwd");
    mkdirSync(cwd, { recursive: true });
    const r = await runCLI(["sync"], 15000, {
      cwd,
      env: {
        HOME: home,
        XDG_CACHE_HOME: join(work, "xdg"),
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_SSH_LOG: sshLog,
        FAKE_SSH_MODE: "ok",
        FAKE_SSH_STDOUT_FILE: body,
      },
    });
    expect(`${r.stdout}${r.stderr}`).not.toContain("no hosts configured");
    expect(r.stdout).toMatch(/main2: synced 0 rows in/);
    expect(r.exitCode).toBe(0);
  });

  test("missing --peer-oas exits 1 and writes no file", () => {
    const r = sh(HOSTS_CFG, ["--peer", "main2", "--peer-ssh", "bhd-main2"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(1);
    expect(existsSync(cfgPath(home))).toBe(false);
  });

  test("--ssh form edits the REMOTE config over ssh BatchMode, not the local one", () => {
    const r = sh(HOSTS_CFG, ["--ssh", "bhd-main2", "--peer", "main4", "--peer-ssh", "bhd-main4", "--peer-oas", "/home/x/.oas/bin/oas"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    expect(readFileSync(sshLog, "utf8")).toContain("BatchMode=yes");
    const text = readFileSync(cfgPath(remoteHome), "utf8");
    expect(count(text, BEGIN)).toBe(1);
    expect(text).toContain("name: main4");
    expect(statSync(cfgPath(remoteHome)).mode & 0o777).toBe(0o600);
    expect(existsSync(cfgPath(home))).toBe(false);
  });
});

describe("oas-sync-schedule.sh (oas-index-sync T7) [C9][C17][C18][C19][D7][D14]", () => {
  test("installs exactly one # oas-sync line", () => {
    const r = sh(SCHEDULE, []);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    const lines = markerLines(home);
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/^\*\/10 \* \* \* \* /);
    expect(lines[0]).toContain(join(oasDir, "oas"));
  });

  test("running twice still leaves exactly one line", () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    expect(sh(SCHEDULE, []).status).toBe(0);
    expect(markerLines(home).length).toBe(1);
  });

  test("unrelated cron lines are kept and a stale # oas-sync line is replaced", () => {
    writeFileSync(cronFile(home), "0 3 * * * /usr/bin/backup --nightly\n*/5 * * * * old-oas-thing sync # oas-sync\n");
    expect(sh(SCHEDULE, []).status).toBe(0);
    const text = cron(home);
    expect(text).toContain("0 3 * * * /usr/bin/backup --nightly");
    expect(text).not.toContain("old-oas-thing");
    expect(markerLines(home).length).toBe(1);
  });

  test("line contains flock -n -E 0 and the lock path", () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    const line = markerLines(home)[0] ?? "";
    expect(line).toContain("flock -n -E 0");
    expect(line).toMatch(/\.cache\/oas\/sync\.lock/);
  });

  test("line sets PATH containing the bun dir", () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    const line = markerLines(home)[0] ?? "";
    const m = line.match(/PATH=(\S+)/);
    expect(m).not.toBeNull();
    expect(m![1].split(":")).toContain(bunDir);
  });

  test("line logs to sync.log and does not redirect to /dev/null", () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    const line = markerLines(home)[0] ?? "";
    expect(line).toContain("sync.log");
    expect(line).not.toContain("/dev/null");
  });

  test("fresh HOME without .cache/oas: dir exists with mode 0700 before the crontab install", () => {
    expect(existsSync(join(home, ".cache/oas"))).toBe(false);
    expect(sh(SCHEDULE, []).status).toBe(0);
    expect(readFileSync(join(home, ".fake-crontab.log"), "utf8")).toContain("install dirmode=700");
    expect(statSync(join(home, ".cache/oas")).mode & 0o777).toBe(0o700);
  });

  test("installed line under env -i with only its own PATH runs sync and exits 0", () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    const line = markerLines(home)[0] ?? "";
    const cmd = line.split(/\s+/).slice(5).join(" ");
    expect(cmd.length).toBeGreaterThan(0);
    const r = spawnSync("env", ["-i", `HOME=${home}`, `FAKE_OAS_LOG=${oasLog}`, "/bin/sh", "-c", cmd], { encoding: "utf8", timeout: 20000 });
    expect(r.status).toBe(0);
    expect(readFileSync(oasLog, "utf8")).toContain("done sync");
  });

  test("a second process started while the first holds the lock exits 0 without running sync", async () => {
    expect(sh(SCHEDULE, []).status).toBe(0);
    const line = markerLines(home)[0] ?? "";
    const cmd = line.split(/\s+/).slice(5).join(" ");
    expect(cmd.length).toBeGreaterThan(0);
    const first = spawn("env", ["-i", `HOME=${home}`, `FAKE_OAS_LOG=${oasLog}`, "FAKE_OAS_SLEEP=2", "/bin/sh", "-c", cmd], { stdio: "ignore" });
    const firstDone = new Promise<number | null>((res) => first.on("close", (c) => res(c)));
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !(existsSync(oasLog) && readFileSync(oasLog, "utf8").includes("start sync"))) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(existsSync(oasLog) && readFileSync(oasLog, "utf8").includes("start sync")).toBe(true);
    const second = spawnSync("env", ["-i", `HOME=${home}`, `FAKE_OAS_LOG=${oasLog}`, "/bin/sh", "-c", cmd], { encoding: "utf8", timeout: 20000 });
    expect(second.status).toBe(0);
    expect(count(readFileSync(oasLog, "utf8"), "start sync")).toBe(1);
    expect(await firstDone).toBe(0);
  });

  test("missing bun exits 1 with a message and leaves the crontab unchanged", () => {
    const seed = "0 3 * * * /usr/bin/backup --nightly\n";
    writeFileSync(cronFile(home), seed);
    const r = sh(SCHEDULE, [], {}, false);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(1);
    expect(r.stderr.toLowerCase()).toContain("bun");
    expect(cron(home)).toBe(seed);
    expect(existsSync(join(home, ".fake-crontab.log"))).toBe(false);
  });

  test("remote form runs crontab via ssh BatchMode and installs into the remote crontab only", () => {
    const r = sh(SCHEDULE, ["bhd-main2"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    const calls = readFileSync(sshLog, "utf8");
    expect(calls).toContain("BatchMode=yes");
    expect(calls).toContain("bhd-main2");
    expect(markerLines(remoteHome).length).toBe(1);
    expect(markerLines(home).length).toBe(0);
    expect(readFileSync(join(remoteHome, ".fake-crontab.log"), "utf8")).toContain("install dirmode=700");
  });
});

describe("oas-host.sh wiring (oas-index-sync T7) [D16][S5]", () => {
  /** Logging ssh (no exec: never runs install.sh): prints a version for --version, a home otherwise; stdin is logged too. */
  function loggingSsh(): void {
    write(
      join(shimDir, "ssh"),
      `#!/usr/bin/env bash
{ printf '%s\\n' "$@"; echo "--END--"; cat; } >> "$FAKE_SSH_LOG" 2>/dev/null
cmd="\${*: -1}"
case "$cmd" in
  *--version*) echo "0.1.0 abc1234" ;;
  *install.sh*|*curl*|*git\\ clone*) ;;
  *) echo "/home/fake" ;;
esac
exit 0
`,
    );
  }

  test("invokes hosts-config and schedule for local and remote, once each side", () => {
    loggingSsh();
    const r = spawnSync("/bin/bash", [OAS_HOST, "bhd-main2", "abc1234"], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 30000,
      env: env({ OAS_PEER_SSH_MAIN4: "bhd-main4", OAS_PEER_OAS_MAIN4: "/home/bhd/.oas/bin/oas" }),
    });
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    // local side: peer main2 block + local cron line
    const local = readFileSync(cfgPath(home), "utf8");
    expect(count(local, BEGIN)).toBe(1);
    expect(local).toContain("name: bhd-main2");
    expect(markerLines(home).length).toBe(1);
    // remote side: reached through ssh (config edit naming main4 + crontab)
    const calls = readFileSync(sshLog, "utf8");
    expect(calls).toMatch(/oas-hosts/);
    expect(calls).toContain("bhd-main4");
    expect(calls).toContain("crontab");
  });

  test("fails loud when OAS_PEER_SSH_MAIN4 / OAS_PEER_OAS_MAIN4 are unset", () => {
    loggingSsh();
    const e = env();
    delete e.OAS_PEER_SSH_MAIN4;
    delete e.OAS_PEER_OAS_MAIN4;
    const r = spawnSync("/bin/bash", [OAS_HOST, "bhd-main2", "abc1234"], { cwd: REPO, encoding: "utf8", timeout: 30000, env: e });
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("OAS_PEER_SSH_MAIN4");
  });

  test("two runs leave one block and one cron line per side", () => {
    loggingSsh();
    const run = () =>
      spawnSync("/bin/bash", [OAS_HOST, "bhd-main2", "abc1234"], {
        cwd: REPO,
        encoding: "utf8",
        timeout: 30000,
        env: env({ OAS_PEER_SSH_MAIN4: "bhd-main4", OAS_PEER_OAS_MAIN4: "/home/bhd/.oas/bin/oas" }),
      });
    expect(run().status).toBe(0);
    expect(run().status).toBe(0);
    expect(count(readFileSync(cfgPath(home), "utf8"), BEGIN)).toBe(1);
    expect(markerLines(home).length).toBe(1);
  });
});
