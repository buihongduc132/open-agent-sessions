/**
 * Frozen contract for `oas skills` (plan flow/plans/2026-12-24-cmd-skill-use.md).
 * One record = one use of a cmd-pallet command or a skill inside one agent session.
 * Metadata only: no prompt, message text, title or secret in any of these shapes.
 */

import type { PerfPayload, PerfReport } from "./perf-types";

export type ItemKind = "cmd" | "skill";
/** `any` = the record does not say which one; the report resolves it against the catalog. */
export type RefKind = ItemKind | "any";
/**
 * typed  = the user asked for it (slash command, `:cmd-pallet-<name>:`, inject-hook marker)
 * called = the agent loaded it by name (Skill, skill_view, cmd_get, cmd_palette read/run, `cmd-pallet read|get|run`)
 * read   = the agent opened its file (Read tool, cat / sed -n / head ...)
 * edit   = the agent wrote its file (NOT a use)
 * scan   = one tool call that opens more than SCAN_LIMIT items (an audit, NOT a use)
 */
export type UseHow = "typed" | "called" | "read" | "edit" | "scan";
export const USE_HOWS: readonly UseHow[] = ["typed", "called", "read"];
export const SCAN_LIMIT = 10;
/** Bump on every change of a detection rule: the ledger then reads every file again and replaces its events. */
export const USES_RULES_VERSION = "uses-3";

export interface UseRef {
  kind: RefKind;
  name: string;
  how: UseHow;
  /** true = written as emoji, `cmd-pallet/x` or `skill/x`: near names may match. false = only the exact name counts. */
  loose: boolean;
}

export interface UseEvent extends UseRef {
  host: string;
  agent: string;
  alias: string;
  sessionId: string;
  /** ISO, never null: records without a timestamp take the file mtime. */
  ts: string;
  project: string | null;
}

/** One session store on this machine. root = directory or sqlite file, by agent. */
export interface StoreRef {
  agent: string;
  alias: string;
  root: string;
}

export interface UseSource {
  host: string;
  /** `<agent>:<alias>` */
  source: string;
  /** Start of proven evidence (A3.1): claude = first day of the last run of transcript days; else the oldest record. null = none. */
  oldest: string | null;
  /** Oldest prompt history entry (claude only, else null). Typed prompts only, so it never feeds `oldest` (A3.1b). */
  typedOldest: string | null;
  /** Events of this source in the window (all hows). */
  events: number;
  /** Non-null = store unreadable; events then come from the ledger only. */
  failed: string | null;
}

/** `oas skills --local-only --format events` output (remote pull shape). */
export interface UsesPayload {
  host: string;
  window: { since: string; until: string };
  events: UseEvent[];
  sources: UseSource[];
  /** [sessionId, "channel:thread_ts"] from local app ledgers, oldest first. */
  links: [string, string][];
  /** Cost pass (perf-types.ts). null = it failed; absent = an older oas. */
  perf?: PerfPayload | null;
}

export interface CatalogEntry {
  kind: ItemKind;
  name: string;
  description: string;
  family: string | null;
  /** Description starts with "LEGACY". */
  legacy: boolean;
  /** ISO date of the first commit that added the item (renames followed); null = unknown. */
  addedAt: string | null;
  /** Earlier names from git renames that are no longer in the catalog; their uses count for this item. */
  formerNames: string[];
  path: string;
}

/**
 * used  = 3 or more sessions · rare = 1 or 2 sessions
 * never = 0 sessions, added before the window · new = 0 sessions, added inside the window
 * undated = 0 sessions and addedAt unknown (never reported as "never used")
 */
export type ItemStatus = "used" | "rare" | "never" | "new" | "undated";
export const ITEM_STATUSES: readonly ItemStatus[] = ["used", "rare", "never", "new", "undated"];
export const RARE_MAX_SESSIONS = 2;

export interface ReportItem extends CatalogEntry {
  sessions: number;
  uses: number;
  lastUsed: string | null;
  status: ItemStatus;
}

/** One item in one session on one UTC day. */
export interface UseRow {
  kind: ItemKind;
  name: string;
  host: string;
  agent: string;
  alias: string;
  sessionId: string;
  project: string | null;
  /** "channel:thread_ts" of the Slack thread that owns the session, when known. */
  thread: string | null;
  /** YYYY-MM-DD (UTC) */
  day: string;
  typed: number;
  called: number;
  read: number;
  last: string;
  /** false = the day is outside the proven evidence of its store: left out of shares only (R8, R8b). */
  counted: boolean;
}

/** stale = the machine did not answer; its last good payload (savedAt) is used. offline = no payload at all. */
export interface ReportHost {
  name: string;
  state: "live" | "stale" | "offline";
  savedAt?: string;
  error?: string;
}

export interface SkillsReport {
  window: { since: string; until: string };
  generatedAt: string;
  hosts: ReportHost[];
  sources: UseSource[];
  /** Every catalog entry (after --kind), most sessions first, then name. */
  items: ReportItem[];
  rows: UseRow[];
  /** Used names that are in no catalog (deleted items, plugin skills, built-in slash commands). */
  unlisted: { name: string; sessions: number; uses: number; lastUsed: string }[];
  /** Records left out of the counts. */
  excluded: { edit: number; scan: number; maintenance: number; duplicate: number };
  /** Cost of loading (perf-types.ts); null = no machine has cost data. */
  perf: PerfReport | null;
  /** All sessions, with a use or not, after the cut of R8. day null = distinct in the window. */
  active: { host: string; agent: string; day: string | null; sessions: number }[];
}

export const SKILLS_FORMATS = ["json", "text", "events"] as const;
export type SkillsFormat = (typeof SKILLS_FORMATS)[number];
export const DEFAULT_SKILLS_SINCE = "45d";
export const SKILLS_EXIT_OK = 0;
export const SKILLS_EXIT_FAILURE = 1;
export const SKILLS_EXIT_ARG = 2;
