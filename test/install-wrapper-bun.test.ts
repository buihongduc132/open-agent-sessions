import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("install.sh wrapper falls back to $HOME/.bun/bin/bun when bun is not on PATH", () => {
  const sh = readFileSync(new URL("../scripts/install.sh", import.meta.url), "utf8");
  expect(sh).toContain('command -v bun');
  expect(sh).toContain('\\$HOME/.bun/bin/bun');
  expect(sh).toContain('exec "\\$BUN_BIN" run');
  expect(sh).not.toContain('exec bun run');
});
