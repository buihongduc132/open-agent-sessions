import { spawn } from "child_process";
import { join } from "path";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";

/**
 * Run the OAS CLI with given arguments and capture output.
 * Uses a 4000ms default timeout (configurable).
 */
export async function runCLI(
  args: string[],
  timeoutMs: number = 4000,
  opts?: { env?: Record<string, string | undefined>; cwd?: string },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const cliPath = join(process.cwd(), "bin", "oas");
    const proc = spawn("bun", [cliPath, ...args], {
      cwd: opts?.cwd ?? process.cwd(),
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
 * Behaviour via env: FAKE_SSH_MODE=ok|hang|gate|garbage|exit1|exit124|exit127|exit137|down (per-host override FAKE_SSH_MODE_<host with - as _>),
 * gate = block until file FAKE_SSH_RELEASE exists (gives up when its dir is gone or after ~20s), then behave as ok.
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
  gate) i=0; while [ ! -e "$FAKE_SSH_RELEASE" ] && [ -d "\${FAKE_SSH_RELEASE%/*}" ] && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done
    [ -n "$file" ] && cat "$file"; exit 0 ;;
  exit124) exit 124 ;;
  exit137) exit 137 ;;
  garbage) echo "warning: not json"; exit 0 ;;
  exit1) [ -n "$file" ] && cat "$file"; echo "remote failure" >&2; exit 1 ;;
  exit127) echo "bash: oas: command not found" >&2; exit 127 ;;
  down) echo "ssh: Could not resolve hostname $target" >&2; exit 255 ;;
esac
`;
  const path = join(dir, "ssh");
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  return dir;
}

/** Row factory for multi-host tests: SessionSummary-shaped JSON row. */
export function hostRow(id: string, updated_at: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `title ${id}`,
    agent: "pi",
    alias: "pi",
    message_count: 1,
    created_at: updated_at,
    updated_at,
    ...extra,
  };
}

export interface MultiHostEnv {
  /** Temp dir used as cwd (holds oas.config.yaml), HOME and cache root. */
  work: string;
  /** Env to pass to runCLI / Bun.spawn. */
  env: Record<string, string>;
  /** File with the argv log of every fake ssh call. */
  sshLog: string;
  /** Writes the stdout body the fake ssh prints for the host (target `bhd-main2`). */
  setRemote(rows: unknown): void;
  /** Absolute path of the fake ssh shim dir. */
  sshDir: string;
}

/**
 * Fixture (oas-multi-machine RED): temp cwd with a pi sessions dir (local sessions
 * `localIds`, each updated at the given ts), config with host `main2` (ssh `bhd-main2`,
 * oas `/home/fake/.oas/bin/oas`), fake ssh on PATH, isolated HOME and XDG_CACHE_HOME.
 */
export function setupMultiHost(
  opts: { local: Array<{ id: string; ts: string; title?: string }>; withHosts?: boolean; hostsYaml?: string },
): MultiHostEnv {
  const work = mkdtempSync(join(tmpdir(), "oas-mh-"));
  const sessions = join(work, "sessions");
  for (const s of opts.local) {
    mkdirSync(join(sessions, s.id), { recursive: true });
    writeFileSync(
      join(sessions, s.id, "e.jsonl"),
      JSON.stringify({ type: "message", timestamp: s.ts, message: { role: "user", content: s.title ?? `local ${s.id}` } }) + "\n",
    );
  }
  const hosts = opts.hostsYaml ??
    (opts.withHosts === false
      ? ""
      : `host_name: main4\nhosts:\n  - name: main2\n    ssh: bhd-main2\n    oas: /home/fake/.oas/bin/oas\n`);
  writeFileSync(
    join(work, "oas.config.yaml"),
    `${hosts}agents:\n  - agent: pi\n    alias: pi\n    enabled: true\n    path: ${sessions}\n`,
  );
  const sshDir = makeFakeSsh(join(work, "fakebin"));
  const sshLog = join(work, "ssh.log");
  const remoteFile = join(work, "remote.json");
  writeFileSync(remoteFile, "[]");
  return {
    work,
    sshDir,
    sshLog,
    env: {
      HOME: work,
      XDG_CACHE_HOME: join(work, "cache"),
      PATH: `${sshDir}:${process.env.PATH ?? ""}`,
      FAKE_SSH_LOG: sshLog,
      FAKE_SSH_STDOUT_FILE: remoteFile,
      FAKE_SSH_MODE: "ok",
    },
    setRemote(rows: unknown) {
      writeFileSync(remoteFile, typeof rows === "string" ? rows : JSON.stringify(rows));
    },
  };
}
