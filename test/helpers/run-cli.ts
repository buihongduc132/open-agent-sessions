import { spawn } from "child_process";
import { join } from "path";
import { chmodSync, mkdirSync, writeFileSync } from "fs";

/**
 * Run the OAS CLI with given arguments and capture output.
 * Uses a 4000ms default timeout (configurable).
 */
export async function runCLI(
  args: string[],
  timeoutMs: number = 4000,
  opts?: { env?: Record<string, string | undefined> },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const cliPath = join(process.cwd(), "bin", "oas");
    const proc = spawn("bun", [cliPath, ...args], {
      cwd: process.cwd(),
      env: opts?.env ? { ...process.env, ...opts.env } : process.env,
    });

    let stdout = "";
    let stderr = "";
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        proc.kill();
        resolve({ exitCode: 1, stdout, stderr: stderr + "\n[timeout]" });
      }
    }, timeoutMs);

    proc.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    proc.on("close", (code: number | null) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });
    proc.on("error", (e: Error) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ exitCode: 1, stdout, stderr: e.message });
      }
    });
  });
}

/**
 * Fixture (oas-multi-machine): writes an executable `ssh` shim into `dir` for PATH injection.
 * Behaviour via env: FAKE_SSH_MODE=ok|hang|garbage|exit1|down (per-host override FAKE_SSH_MODE_<host with - as _>),
 * stdout body from file FAKE_SSH_STDOUT_FILE (per-host FAKE_SSH_STDOUT_FILE_<host>).
 * Every call appends its argv (one arg per line, then a line "--END--") to FAKE_SSH_LOG.
 * Target host = 5th argv (after the 4 base -o args). Returns the dir to prepend to PATH.
 */
export function makeFakeSsh(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const script = `#!/usr/bin/env bash
if [ -n "$FAKE_SSH_LOG" ]; then { printf '%s\\n' "$@"; echo "--END--"; } >> "$FAKE_SSH_LOG"; fi
target="$5"; key="\${target//[^A-Za-z0-9]/_}"
modevar="FAKE_SSH_MODE_$key"; filevar="FAKE_SSH_STDOUT_FILE_$key"
mode="\${!modevar:-\${FAKE_SSH_MODE:-ok}}"; file="\${!filevar:-$FAKE_SSH_STDOUT_FILE}"
case "$mode" in
  ok) [ -n "$file" ] && cat "$file"; exit 0 ;;
  hang) sleep 300 ;;
  garbage) echo "warning: not json"; exit 0 ;;
  exit1) [ -n "$file" ] && cat "$file"; echo "remote failure" >&2; exit 1 ;;
  down) echo "ssh: Could not resolve hostname $target" >&2; exit 255 ;;
esac
`;
  const path = join(dir, "ssh");
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  return dir;
}
