import { homedir } from "node:os";
import { defaultProjectMemoryPath } from "../stats/project/memory";
/**
 * `oas usage` (plan R12): fleet tokens / cost / quota rollup by host, provider, model, project, ticket, topic.
 */
import { defaultBoardPath, readBoardSnapshot } from "../usage/attribute";
import { collectFleetUsage, collectLocalUsage, loadUsageRuntime } from "../usage/collect";
import { loadPrices } from "../usage/price";
import { buildUsageReport } from "../usage/rollup";
import { resolveHostName } from "../stats/collect";
import type { UsageAxis, UsageFormat, UsagePayload, UsageReport } from "../usage/types";
import {
  DEFAULT_USAGE_GROUP_BY,
  MAX_USAGE_AXES,
  USAGE_AXES,
  USAGE_EXIT_ARG,
  USAGE_EXIT_FAILURE,
  USAGE_EXIT_OK,
  USAGE_FORMATS,
  UsageArgError,
} from "../usage/types";
import { parseUsageWindow } from "../usage/window";

export interface UsageIo {
  out(s: string): void;
  err(s: string): void;
}

export interface UsageDeps {
  now?: Date;
  /** Test seam: replaces local/fleet collection. */
  collect?: (window: { since: string; until: string }) => Promise<{ payloads: UsagePayload[]; offline: { name: string; error: string }[] }>;
  boardPath?: string;
}

export interface UsageArgs {
  groupBy: UsageAxis[];
  since?: string;
  until?: string;
  format: UsageFormat;
  localOnly: boolean;
  boardPath?: string;
  quotaPath?: string;
}

const defaultIo: UsageIo = {
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
};

function str(opts: Record<string, unknown>, key: string): string | undefined {
  const v = opts[key];
  if (v === undefined || v === null || typeof v === "boolean") return undefined;
  const s = String(v).trim();
  return s === "" ? undefined : s;
}

const VALUE_FLAGS = ["since", "until", "group-by", "format", "board-snapshot", "quota-snapshot"] as const;
const BOOL_FLAGS = ["local-only", "help", "h"] as const;
const KNOWN = new Set<string>([...VALUE_FLAGS, ...BOOL_FLAGS]);

/**
 * Throws UsageArgError naming the bad token: unknown option key, value flag without a value (`--<flag>`),
 * unknown axis, > 3 axes, unknown format.
 */
export function parseUsageArgs(opts: Record<string, unknown>): UsageArgs {
  for (const key of Object.keys(opts)) {
    if (key === "_" || key === "positional" || key === "command") continue;
    if (!KNOWN.has(key)) throw new UsageArgError(key, `unknown option: "${key}"`);
  }
  for (const flag of VALUE_FLAGS) {
    const v = opts[flag];
    if (v === true || v === false || (typeof v === "string" && v.trim() === "")) {
      throw new UsageArgError(`--${flag}`, `--${flag} needs a value`);
    }
  }
  let groupBy = [...DEFAULT_USAGE_GROUP_BY];
  const raw = str(opts, "group-by");
  if (raw !== undefined) {
    const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
    for (const p of parts) {
      if (!(USAGE_AXES as readonly string[]).includes(p)) throw new UsageArgError(p, `unknown axis: "${p}" (use ${USAGE_AXES.join(", ")})`);
    }
    const unique = [...new Set(parts)] as UsageAxis[];
    if (unique.length > MAX_USAGE_AXES) {
      throw new UsageArgError(raw, `too many axes (max ${MAX_USAGE_AXES}): "${raw}"`);
    }
    if (unique.length) groupBy = unique;
  }
  const format = (str(opts, "format") ?? "json") as UsageFormat;
  if (!(USAGE_FORMATS as readonly string[]).includes(format)) {
    throw new UsageArgError(format, `unknown format: "${format}" (use json, text or events)`);
  }
  return {
    groupBy,
    since: str(opts, "since"),
    until: str(opts, "until"),
    format,
    localOnly: opts["local-only"] === true || opts["local-only"] === "true",
    boardPath: str(opts, "board-snapshot"),
    quotaPath: str(opts, "quota-snapshot"),
  };
}

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const usd = (n: number) => (n === 0 ? "-" : `$${n.toFixed(2)}`);

function table(rows: string[][]): string {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length)));
  return rows.map((r) => r.map((cell, c) => (c < r.length - 1 ? cell.padEnd(widths[c]) : cell)).join("  ").trimEnd()).join("\n") + "\n";
}

/** Human table. `~` marks rows whose total includes session-level (time-approximate) tokens. */
export function formatUsageText(r: UsageReport): string {
  const head = [...r.groupBy, "input", "output", "cacheRead", "cacheWrite", "reasoning", "totalOnly", "total", "measured", "estimated", "unpriced tok"];
  const line = (key: string[], g: UsageReport["groups"][number]) => [
    ...key,
    int(g.tokens.input),
    int(g.tokens.output),
    int(g.tokens.cacheRead),
    int(g.tokens.cacheWrite),
    int(g.tokens.reasoning),
    int(g.tokens.totalOnly),
    `${int(g.tokens.total)}${g.tokens.sessionLevel > 0 ? "~" : ""}`,
    usd(g.cost.measuredUsd),
    usd(g.cost.estimatedUsd),
    int(g.cost.unpricedTokens),
  ];
  const rows = [head, ...r.groups.map((g) => line(r.groupBy.map((a) => g.key[a] ?? ""), g)), line(r.groupBy.map((_, i) => (i === 0 ? "TOTAL" : "")), r.totals)];
  let out = `oas usage ${r.window.since} .. ${r.window.until} (generated ${r.generatedAt})\n\n${table(rows)}`;
  out += "~ = includes session-level totals (time placement approximate). measured = agent-reported cost; estimated = API list price; never summed.\n";
  if (r.timing.approximate) out += `Approximate timing by ${r.timing.attribution}. ${int(r.timing.approximateTokens)} tokens, ${r.timing.crossingSessions} sessions cross window boundaries.\n`;
  if (r.totals.unknownTokenEvents) out += `Unknown token counts for ${r.totals.unknownTokenEvents} events. Totals are lower bounds.\n`;
  if (r.ambiguousCopies) out += "Ambiguous copies retained. Totals may include duplicate sessions.\n";
  const rc = r.reconcile;
  out += `\nreconcile: ${rc.ok ? "ok" : "MISMATCH"} · complete ${rc.complete ? "yes" : "no"} · raw ${int(rc.raw.events)} events / ${int(rc.raw.tokens)} tok · kept ${int(rc.kept.events)} / ${int(rc.kept.tokens)} tok · groups ${int(rc.groupTokens)} tok`;
  if (rc.failedSources.length) out += ` · failed: ${rc.failedSources.join(", ")}`;
  out += "\n";
  out += `hosts: ${r.hosts.map((h) => `${h.name}=${h.state}${h.error ? ` (${h.error})` : ""}`).join(", ")}\n`;
  const a = r.attribution;
  out += `attribution: ${a.ledgerLinks} ledger links in ${a.ledgerFiles} files · board ${a.boardAvailable ? `captured ${a.boardCapturedAt}` : `unavailable (${a.boardPath})`} · unattributed tok project ${int(r.unattributed.project)} ticket ${int(r.unattributed.ticket)} topic ${int(r.unattributed.topic)}\n`;
  if (r.missingRates.length) {
    out += `\nmissing rates:\n${table([["provider", "model", "missing", "tokens", "events"], ...r.missingRates.map((m) => [m.provider ?? "-", m.model ?? "-", m.missingKeys.join(","), int(m.tokens), String(m.events)])])}`;
  }
  out += "\nquota:\n";
  const qrows = [["host", "provider", "source", "account", "window", "left%", "reset", "observed", "stale"]];
  for (const s of r.quota.snapshots) {
    for (const w of s.windows) {
      qrows.push([w.host, w.provider, w.source, w.account ?? "-", w.window, w.leftPct === null ? "-" : String(w.leftPct), w.resetAt ?? "-", w.observedAt ?? "-", w.stale ? "stale" : ""]);
    }
  }
  out += qrows.length > 1 ? table(qrows) : "(no quota snapshot)\n";
  for (const s of r.quota.snapshots) {
    const un = Object.entries(s.unavailable).map(([k, v]) => `${k} ${v}`).join(", ");
    out += `snapshot ${s.host}: captured ${s.capturedAt ?? "?"}${un ? ` · unavailable credentials: ${un}` : ""}\n`;
  }
  if (r.quota.unavailableHosts.length) out += `no quota snapshot: ${r.quota.unavailableHosts.join(", ")}\n`;
  return out;
}

/** Exit 0 ok, 2 bad argument (one stderr line, nothing collected), 1 runtime failure. */
export async function runUsage(argv: Record<string, unknown>, io: UsageIo = defaultIo, deps: UsageDeps = {}): Promise<number> {
  let args: UsageArgs;
  let window: { since: string; until: string };
  try {
    args = parseUsageArgs(argv);
    window = parseUsageWindow({ since: args.since, until: args.until }, deps.now ?? new Date());
  } catch (error) {
    if (error instanceof UsageArgError) {
      io.err(`oas usage: ${error.message}\n`);
      return USAGE_EXIT_ARG;
    }
    throw error;
  }
  try {
    let collected: { payloads: UsagePayload[]; offline: { name: string; error: string }[] };
    if (deps.collect) collected = await deps.collect(window);
    else {
      const { config, registry, skipped } = loadUsageRuntime();
      const opts = { quotaPath: args.quotaPath, skipped, memoryPath: defaultProjectMemoryPath(process.env.HOME || homedir()) };
      collected = args.localOnly || args.format === "events"
        ? { payloads: [collectLocalUsage(registry, resolveHostName(config), window, opts)], offline: [] }
        : await collectFleetUsage(config, registry, window, opts);
    }
    if (args.format === "events") {
      io.out(JSON.stringify(collected.payloads[0]));
      return USAGE_EXIT_OK;
    }
    const boardPath = args.boardPath ?? deps.boardPath ?? defaultBoardPath();
    const report = buildUsageReport({
      ...collected,
      groupBy: args.groupBy,
      window,
      board: readBoardSnapshot(boardPath),
      boardPath,
      prices: loadPrices(),
      generatedAt: (deps.now ?? new Date()).toISOString(),
    });
    io.out(args.format === "text" ? formatUsageText(report) : JSON.stringify(report));
    return USAGE_EXIT_OK;
  } catch (error) {
    io.err(`oas usage: ${(error as Error).message}\n`);
    return USAGE_EXIT_FAILURE;
  }
}
