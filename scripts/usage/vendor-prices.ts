#!/usr/bin/env bun
/**
 * Refresh src/usage/vendor/prices.json from LiteLLM `model_prices_and_context_window.json` at a pinned commit.
 * Usage: bun scripts/usage/vendor-prices.ts <litellm-commit-sha> <expected-sha256-of-upstream-file>
 * Keeps only the 5 per-token cost keys `oas usage` prices with; writes SOURCE.md with commit + hashes.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const PRICE_KEYS = [
  "input_cost_per_token",
  "output_cost_per_token",
  "cache_read_input_token_cost",
  "cache_creation_input_token_cost",
  "cache_creation_input_token_cost_above_1hr",
] as const;

const [commit, expected] = process.argv.slice(2);
if (!commit || !expected) {
  console.error("usage: vendor-prices.ts <commit-sha> <sha256>");
  process.exit(2);
}
const url = `https://raw.githubusercontent.com/BerriAI/litellm/${commit}/model_prices_and_context_window.json`;
const res = await fetch(url);
if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`);
const raw = Buffer.from(await res.arrayBuffer());
const got = createHash("sha256").update(raw).digest("hex");
if (got !== expected) throw new Error(`sha256 mismatch: got ${got}, expected ${expected}`);
const full = JSON.parse(raw.toString("utf8")) as Record<string, Record<string, unknown>>;
const out: Record<string, Record<string, number>> = {};
for (const name of Object.keys(full).sort()) {
  const entry = full[name];
  if (!entry || typeof entry !== "object" || typeof entry.input_cost_per_token !== "number") continue;
  const row: Record<string, number> = {};
  for (const k of PRICE_KEYS) if (typeof entry[k] === "number") row[k] = entry[k] as number;
  out[name] = row;
}
const dir = join(import.meta.dir, "..", "..", "src", "usage", "vendor");
const text = JSON.stringify(out);
writeFileSync(join(dir, "prices.json"), text + "\n");
const trimmed = createHash("sha256").update(text + "\n").digest("hex");
writeFileSync(
  join(dir, "SOURCE.md"),
  `# Vendored price table\n\n- Upstream: ${url}\n- Upstream sha256: ${got}\n- Trimmed to keys: ${PRICE_KEYS.join(", ")}\n- Models: ${Object.keys(out).length}\n- prices.json sha256: ${trimmed}\n- Refresh: \`bun scripts/usage/vendor-prices.ts <commit> <sha256>\`\n- These are API list prices. Estimates from them are not bills.\n`,
);
console.log(`wrote ${Object.keys(out).length} models, sha256 ${trimmed}`);
