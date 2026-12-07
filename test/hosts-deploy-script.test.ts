import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = resolve(dirname(import.meta.path as never), "..");
const SCRIPT = join(REPO, "ops/deploy/oas-host.sh");

let work: string;
let log: string;

/** ssh shim: logs argv; prints a version for `--version` commands, nothing for install, a home dir otherwise. */
function makeShim(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const body = `#!/usr/bin/env bash
{ printf '%s\\n' "$@"; echo "--END--"; } >> "$FAKE_SSH_LOG"
cmd="\${*: -1}"
case "$cmd" in
  *--version*) echo "$FAKE_VERSION" ;;
  *install.sh*|*curl*|*git\\ clone*) ;;
  *) echo "/home/fake" ;;
esac
exit 0
`;
  const p = join(dir, "ssh");
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  // oas-index-sync T7: oas-host.sh also installs a cron line + hosts config; keep it off the real HOME/crontab.
  for (const [name, text] of [
    ["crontab", '#!/usr/bin/env bash\ncase "${1:-}" in -l) exit 1 ;; *) cat > /dev/null ;; esac\n'],
    ["bun", "#!/usr/bin/env bash\necho 1.2.3\n"],
    ["oas", "#!/usr/bin/env bash\nexit 0\n"],
  ] as const) {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
  }
}

function run(args: string[], version = "0.1.0 abc1234") {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 30000,
    env: {
      ...process.env,
      PATH: `${join(work, "bin")}:${process.env.PATH}`,
      FAKE_SSH_LOG: log,
      FAKE_VERSION: version,
      HOME: join(work, "home"),
      OAS_PEER_SSH_MAIN4: "bhd-main4",
      OAS_PEER_OAS_MAIN4: "/home/fake/.oas/bin/oas",
    },
  });
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "oas-deploy-"));
  log = join(work, "ssh.log");
  makeShim(join(work, "bin"));
  mkdirSync(join(work, "home"), { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

describe("ops/deploy/oas-host.sh (oas-multi-machine T6) [C8][C15][G9]", () => {
  test("script exists, is executable, passes bash -n", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
    expect(spawnSync("bash", ["-n", SCRIPT]).status).toBe(0);
    expect(readFileSync(SCRIPT, "utf8")).not.toContain("NOT_IMPLEMENTED");
  });

  test("runs install remotely with OAS_INSTALL_DIR and OAS_BIN_DIR under ~/.oas, exit 0 on sha match", () => {
    const r = run(["bhd-main2", "abc1234"]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("bhd-main2");
    expect(calls).toContain("OAS_INSTALL_DIR");
    expect(calls).toContain("OAS_BIN_DIR");
    expect(calls).toContain(".oas");
    expect(calls).toContain("install.sh");
  });

  test("prints the absolute oas path", () => {
    const r = run(["bhd-main2", "abc1234"]);
    expect(r.stdout).toMatch(/\/\.oas\/bin\/oas/);
    expect(r.stdout).toContain("abc1234");
  });

  test("exits non-zero when the remote sha differs from expected-sha", () => {
    const r = run(["bhd-main2", "deadbee"], "0.1.0 abc1234");
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain("deadbee");
  });

  test("never touches ~/.local/bin/oas or an existing checkout [E7]", () => {
    run(["bhd-main2", "abc1234"]);
    const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
    expect(calls.length).toBeGreaterThan(0);
    expect(calls).not.toContain(".local/bin");
    expect(calls).not.toContain("open-agent-sessions");
  });

  test("missing ssh-host arg => non-zero usage error", () => {
    const r = run([]);
    expect(r.stderr).not.toContain("NOT_IMPLEMENTED");
    expect(r.status).not.toBe(0);
    expect(r.stderr.toLowerCase()).toContain("usage");
  });
});
