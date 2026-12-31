import { unknownTokens } from "./dedupe";
/**
 * API list-price estimates (plan R8). Vendored LiteLLM table; see vendor/SOURCE.md.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UsageEvent } from "./types";

export type PriceRow = Partial<Record<PriceKey, number>>;
export type PriceTable = Record<string, PriceRow>;
export type PriceKey =
  | "input_cost_per_token"
  | "output_cost_per_token"
  | "cache_read_input_token_cost"
  | "cache_creation_input_token_cost"
  | "cache_creation_input_token_cost_above_1hr";

const PREFIXES = ["", "anthropic/", "openai/", "gemini/", "xai/", "zai/", "deepseek/", "dashscope/", "openrouter/"];

let cached: PriceTable | null = null;

/** The vendored table (memoised). */
export function loadPrices(): PriceTable {
  if (!cached) cached = JSON.parse(readFileSync(join(import.meta.dir, "vendor", "prices.json"), "utf8")) as PriceTable;
  return cached;
}

/** Table row of a model name, trying common provider prefixes and the bare name after a `/`. */
export function priceRow(model: string | null, prices: PriceTable): PriceRow | null {
  if (!model) return null;
  const names = [model, model.replace(/^req\//, ""), model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model];
  for (const name of names) for (const p of PREFIXES) if (prices[p + name]) return prices[p + name];
  return null;
}

/**
 * Estimated USD of one event. usd null when the model is unknown (["model"]), the event only has a total
 * (["totalOnly"]) or a rate needed for a non-zero token kind is missing (those keys). Reasoning at the output rate;
 * 1h cache writes at the 1h rate, never the 5m rate.
 */
export function priceEvent(ev: UsageEvent, prices: PriceTable): { usd: number | null; missingKeys: string[] } {
  if (unknownTokens(ev)) return { usd: null, missingKeys: ["tokens"] };
  if ((ev.totalOnly ?? 0) > 0) return { usd: null, missingKeys: ["totalOnly"] };
  const any = (ev.input ?? 0) + (ev.output ?? 0) + (ev.reasoning ?? 0) + (ev.cacheRead ?? 0) + (ev.cacheWrite ?? 0);
  if (any === 0) return { usd: 0, missingKeys: [] }; // nothing to price
  const row = priceRow(ev.model, prices);
  if (!row) return { usd: null, missingKeys: ["model"] };
  const cw1h = ev.cacheWrite1h ?? 0;
  const parts: [PriceKey, number][] = [
    ["input_cost_per_token", ev.input ?? 0],
    ["output_cost_per_token", (ev.output ?? 0) + (ev.reasoning ?? 0)],
    ["cache_read_input_token_cost", ev.cacheRead ?? 0],
    ["cache_creation_input_token_cost", Math.max(0, (ev.cacheWrite ?? 0) - cw1h)],
    ["cache_creation_input_token_cost_above_1hr", cw1h],
  ];
  let usd = 0;
  const missing: string[] = [];
  for (const [key, n] of parts) {
    if (!n) continue;
    const rate = row[key];
    if (typeof rate !== "number") missing.push(key);
    else usd += n * rate;
  }
  return missing.length ? { usd: null, missingKeys: missing } : { usd, missingKeys: [] };
}
