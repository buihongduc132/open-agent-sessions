import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRIPT = join(REPO, "ops", "deploy", "oas-dash.sh");

let root: string;
let bin: string;

function fakeSs(taken: string[]): void {
  const lines = taken
    .map((p) => `LISTEN 0 511 127.0.0.1:${p} 0.0.0.0:* users:(("other",pid=1,fd=3))`)
    .join("\n");
  writeFileSync(join(bin, "ss"), `#!/bin/sh\ncat <<'EOT'\nState Recv-Q Send-Q Local Address:Port Peer Address:Port Process\n${lines}\nEOT\n`);
  chmodSync(join(bin, "ss"), 0o755);
}

async function dry(): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["bash", SCRIPT, "--dry-run"], {
    cwd: REPO,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "oas-deploy-")));
  bin = join(root, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("ops/deploy/oas-dash.sh --dry-run (T12, G10)", () => {
  test("script and ecosystem file exist", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(existsSync(join(REPO, "ops", "deploy", "ecosystem.oas-dash.config.cjs"))).toBe(true);
  });

  test("ecosystem path used by the script ends with .config.cjs (pm2 isConfigFile)", () => {
    const m = readFileSync(SCRIPT, "utf8").match(/pm2 startOrReload (\S+)/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/\.config\.cjs$/);
    expect(existsSync(join(REPO, m![1]))).toBe(true);
  });

  test("ecosystem runs bun as executable (interpreter none), not via pm2 container", () => {
    const eco = require(join(REPO, "ops", "deploy", "ecosystem.oas-dash.config.cjs"));
    const app = eco.apps[0];
    expect(app.interpreter).toBe("none");
    expect(app.args.startsWith("bin/oas")).toBe(true);
  });

  test("port 8797 taken: non-zero exit naming 8797", async () => {
    fakeSs(["8797"]);
    const r = await dry();
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toContain("8797");
  });

  test("port 18799 taken: non-zero exit naming 18799", async () => {
    fakeSs(["18799"]);
    const r = await dry();
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toContain("18799");
  });

  test("free ports: exit 0 and the 4 planned commands are printed", async () => {
    fakeSs([]);
    const r = await dry();
    expect(r.code).toBe(0);
    expect(r.out).toContain("pm2 startOrReload");
    expect(r.out).toContain("pm2 save");
    expect(r.out).toContain("tailscale serve --bg --https=18799 http://127.0.0.1:8797");
    expect(r.out).toContain("/healthz");
  });
});
