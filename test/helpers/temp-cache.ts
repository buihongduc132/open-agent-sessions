/** Keep tests off the real ~/.cache: point XDG_CACHE_HOME at a temp dir for one test file. */
import { afterAll, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function useTempXdgCache(): void {
  let dir = "";
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.XDG_CACHE_HOME;
    dir = mkdtempSync(join(tmpdir(), "oas-xdg-"));
    process.env.XDG_CACHE_HOME = dir;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
}
