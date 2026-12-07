/**
 * `oas dash serve`: wires config, the stats collector and the HTTP server.
 * The local scan runs in a child process so a cold scan never blocks the server loop (G7).
 */
import { collectAllStats } from "../stats/hosts";
import { loadStatsRuntime } from "../stats/runtime";
import type { SessionStats } from "../stats/types";
import { getDashConfig } from "./config";
import { startDash } from "./server";

function gitSha(): string {
  try {
    const res = Bun.spawnSync(["git", "-C", import.meta.dir, "rev-parse", "--short", "HEAD"], { stdout: "pipe", stderr: "ignore" });
    const sha = res.stdout.toString().trim();
    return sha || "unknown";
  } catch {
    return "unknown";
  }
}

/** A hung child must not block every later refresh (one in-flight refresh at a time). */
const LOCAL_SCAN_TIMEOUT_MS = 600_000;

async function localRowsInChild(binPath: string): Promise<SessionStats[]> {
  const proc = Bun.spawn([process.execPath, binPath, "stats", "--local-only", "--format", "rows"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const killer = setTimeout(() => proc.kill(9), LOCAL_SCAN_TIMEOUT_MS);
  let out: string;
  let err: string;
  let code: number;
  try {
    [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  } finally {
    clearTimeout(killer);
  }
  if (err) process.stderr.write(err);
  if (code !== 0) throw new Error(`local stats exited ${code}`);
  return JSON.parse(out) as SessionStats[];
}

export async function runDashServe(options: Record<string, string | number | boolean>, binPath: string): Promise<void> {
  const base = getDashConfig();
  const port = typeof options.port === "number" ? options.port : base.port;
  const host = typeof options.host === "string" ? options.host : base.host;
  const { config, registry } = loadStatsRuntime();
  const sha = gitSha();
  const handle = startDash({
    port,
    host,
    sha,
    quota: config.quota,
    loadRows: () =>
      collectAllStats(config, registry, {
        collectLocal: async (name) => {
          const rows = (await localRowsInChild(binPath)).map((r) => ({ ...r, host: name }));
          const coverage: Record<string, number> = {};
          for (const r of rows) coverage[`${r.agent}:${r.alias}`] = (coverage[`${r.agent}:${r.alias}`] ?? 0) + 1;
          return { rows, coverage };
        },
      }),
  });
  process.stderr.write(`oas dash: listening on http://${host}:${handle.port} (${sha})\n`);
  const stop = () => {
    handle.stop();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
