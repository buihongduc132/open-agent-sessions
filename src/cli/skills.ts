/**
 * `oas skills`: which cmd-pallet commands and skills were used, by which session, harness and machine,
 * and which were used least or never.
 */
import { homedir } from "node:os";
import { resolveHostName } from "../stats/collect";
import { loadStatsConfig } from "../stats/runtime";
import { UsageArgError } from "../usage/types";
import { parseUsageWindow } from "../usage/window";
import { loadCatalog } from "../uses/catalog";
import { collectFleetUses, collectLocalUses } from "../uses/collect";
import type { LoadRow, PerfReport } from "../uses/perf-types";
import { buildSkillsReport, type OfflineHost } from "../uses/report";
import {
  DEFAULT_SKILLS_SINCE,
  ITEM_STATUSES,
  SKILLS_EXIT_ARG,
  SKILLS_EXIT_FAILURE,
  SKILLS_EXIT_OK,
  SKILLS_FORMATS,
  type CatalogEntry,
  type ItemKind,
  type ItemStatus,
  type SkillsFormat,
  type SkillsReport,
  type UsesPayload,
} from "../uses/types";

export interface SkillsIo {
  out(s: string): void;
  err(s: string): void;
}

export interface SkillsDeps {
  now?: Date;
  /** Test seam: replaces local/fleet collection. */
  collect?: (window: { since: string; until: string }) => Promise<{ payloads: UsesPayload[]; offline: OfflineHost[] }>;
  catalog?: CatalogEntry[];
}

export interface SkillsArgs {
  since: string;
  until?: string;
  kind?: ItemKind;
  status?: ItemStatus;
  format: SkillsFormat;
  localOnly: boolean;
}

const defaultIo: SkillsIo = {
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
};

const VALUE_FLAGS = ["since", "until", "kind", "status", "format"] as const;
const KNOWN = new Set<string>([...VALUE_FLAGS, "local-only", "help", "h"]);

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], flag: string): T | undefined {
  if (value === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new UsageArgError(value, `unknown --${flag}: "${value}" (use ${allowed.join(", ")})`);
  }
  return value as T;
}

/** Throws UsageArgError naming the bad token. */
export function parseSkillsArgs(opts: Record<string, unknown>): SkillsArgs {
  for (const key of Object.keys(opts)) if (!KNOWN.has(key)) throw new UsageArgError(key, `unknown option: "${key}"`);
  const value = (flag: (typeof VALUE_FLAGS)[number]): string | undefined => {
    const v = opts[flag];
    if (v === undefined) return undefined;
    if (typeof v === "boolean" || String(v).trim() === "") throw new UsageArgError(`--${flag}`, `--${flag} needs a value`);
    return String(v).trim();
  };
  return {
    since: value("since") ?? DEFAULT_SKILLS_SINCE,
    until: value("until"),
    kind: oneOf(value("kind"), ["cmd", "skill"] as const, "kind"),
    status: oneOf(value("status"), ITEM_STATUSES, "status"),
    format: oneOf(value("format"), SKILLS_FORMATS, "format") ?? "json",
    localOnly: opts["local-only"] === true || opts["local-only"] === "true",
  };
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows.map((r) => r.map((cell, c) => (c < r.length - 1 ? cell.padEnd(widths[c]) : cell)).join("  ").trimEnd()).join("\n") + "\n";
}

/** Nearest rank; "-" without a measured value. */
function seconds(sorted: number[], p: number): string {
  return sorted.length ? (sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] / 1000).toFixed(1) : "-";
}

/**
 * What a command and a skill cost to load, against the list that is always present. Loads, calls and time are of
 * loads that needed a tool call; tokens and price per load also count text that was already in the context (R5).
 */
function formatCost(perf: PerfReport): string {
  const sum = <T>(rows: T[], value: (row: T) => number) => rows.reduce((n, row) => n + value(row), 0);
  const price = (l: LoadRow) => l.usd.text + l.usd.requests + l.usd.kept;
  const per = (total: number, n: number, digits: number) => (n ? (total / n).toFixed(digits) : "-");
  const loads = [["kind", "loads", "in context", "calls/load", "p50 s", "p90 s", "total h", "tokens/load", "USD/load"]];
  for (const kind of ["cmd", "skill"] as const) {
    const all = perf.loads.filter((l) => l.kind === kind);
    const called = all.filter((l) => l.route !== "inline");
    const waits = called.flatMap((l) => (l.waitMs === null ? [] : [l.waitMs])).sort((a, b) => a - b);
    loads.push([
      kind, String(called.length), String(all.length - called.length), per(sum(called, (l) => l.calls), called.length, 2),
      seconds(waits, 0.5), seconds(waits, 0.9), (sum(called, (l) => l.waitShareMs ?? 0) / 3_600_000).toFixed(2),
      per(sum(all, (l) => l.tokens), all.length, 0), per(sum(all, price), all.length, 4),
    ]);
  }
  const lists = [["list", "sessions", "tokens/session", "USD/session"]];
  for (const group of ["cmd", "ref", "skill"] as const) {
    const rows = perf.lists.filter((l) => l.group === group);
    const threads = sum(rows, (l) => l.threads);
    lists.push([
      group === "ref" ? "files that are not commands" : group, String(threads),
      per(sum(rows, (l) => l.tokensPerThread * l.threads), threads, 0), per(sum(rows, (l) => l.usd.text + l.usd.kept), threads, 4),
    ]);
  }
  const notes = [
    `${perf.loads.filter((l) => l.route !== "inline" && l.waitMs === null).length} loads without a measured time`,
    ...(perf.unmeasured.length ? [`not measured: ${perf.unmeasured.join(", ")}`] : []),
    ...(perf.unread.length ? [`not read: ${perf.unread.join(", ")}`] : []),
    ...(perf.missing.length ? [`no cost data: ${perf.missing.join(", ")}`] : []),
  ];
  return (
    `\nCost of loading (one rate for all: ${perf.rates.model}; tokens = characters / 4; output tokens left out):\n` +
    `${table(loads)}\nAlways-present list, per session:\n${table(lists)}${notes.join(" · ")}\n`
  );
}

/** Items first; the evidence (how far back each source goes, machines without an answer) closes the text. */
export function formatSkillsText(r: SkillsReport): string {
  const rows = [["status", "kind", "sessions", "uses", "last used", "added", "name"]];
  for (const i of r.items) {
    rows.push([i.status, i.kind, String(i.sessions), String(i.uses), i.lastUsed?.slice(0, 10) ?? "-", i.addedAt?.slice(0, 10) ?? "?", i.name]);
  }
  let out = `oas skills ${r.window.since} .. ${r.window.until} (generated ${r.generatedAt})\n\n${table(rows)}`;
  const e = r.excluded;
  out += `\n${r.unlisted.length} used names are in no catalog · left out: edit ${e.edit}, scan ${e.scan}, maintenance ${e.maintenance}, duplicate ${e.duplicate}\n`;
  if (r.perf) out += formatCost(r.perf);
  out += "\nProven evidence per source (a use before `oldest` may be missing):\n";
  const sources = [["machine", "source", "oldest", "uses seen", "note"]];
  for (const s of r.sources) {
    const note = [s.typedOldest ? `typed prompts since ${s.typedOldest.slice(0, 10)}` : "", s.failed ?? ""].filter(Boolean).join("; ");
    sources.push([s.host, s.source, s.oldest?.slice(0, 10) ?? "none", String(s.events), note]);
  }
  out += table(sources);
  for (const h of r.hosts) {
    if (h.state === "offline") out += `machine ${h.name} is offline: its uses are missing (${h.error})\n`;
    if (h.state === "stale") out += `${h.name} did not answer: its records end at ${h.savedAt?.slice(0, 16)}Z (${h.error})\n`;
  }
  return out;
}

/** Exit 0 ok, 2 bad argument (one stderr line, nothing collected), 1 runtime failure. */
export async function runSkills(argv: Record<string, unknown>, io: SkillsIo = defaultIo, deps: SkillsDeps = {}): Promise<number> {
  const now = deps.now ?? new Date();
  let args: SkillsArgs;
  let window: { since: string; until: string };
  try {
    args = parseSkillsArgs(argv);
    window = parseUsageWindow({ since: args.since, until: args.until }, now);
  } catch (error) {
    if (error instanceof UsageArgError) {
      io.err(`oas skills: ${error.message}\n`);
      return SKILLS_EXIT_ARG;
    }
    throw error;
  }
  try {
    const home = process.env.HOME || homedir();
    let collected: { payloads: UsesPayload[]; offline: OfflineHost[] };
    if (deps.collect) collected = await deps.collect(window);
    else {
      const config = loadStatsConfig(process.cwd(), home);
      collected = args.localOnly || args.format === "events"
        ? { payloads: [collectLocalUses(home, resolveHostName(config), window)], offline: [] }
        : await collectFleetUses(config, home, window, { now });
    }
    if (args.format === "events") {
      io.out(JSON.stringify(collected.payloads[0]));
      return SKILLS_EXIT_OK;
    }
    const report = buildSkillsReport({
      ...collected,
      catalog: deps.catalog ?? loadCatalog({ home }),
      window,
      generatedAt: now.toISOString(),
      kind: args.kind,
    });
    if (args.status) {
      report.items = report.items.filter((i) => i.status === args.status);
      const kept = new Set(report.items.map((i) => `${i.kind}:${i.name}`));
      report.rows = report.rows.filter((row) => kept.has(`${row.kind}:${row.name}`));
    }
    io.out(args.format === "text" ? formatSkillsText(report) : JSON.stringify(report));
    return SKILLS_EXIT_OK;
  } catch (error) {
    io.err(`oas skills: ${(error as Error).message}\n`);
    return SKILLS_EXIT_FAILURE;
  }
}
