/**
 * Shared helpers for the `oas skills` RED tests (session stores: ./stores.ts). No tests here.
 * Plan: flow/plans/2026-12-24-cmd-skill-use.md (rev 5). Frozen shapes: src/uses/types.ts.
 * Modules under test are loaded lazily (`load`) so that each test fails on its own while src/uses is missing.
 * Record shapes follow real records of each harness; every text is invented.
 *
 * ── Interfaces the tests rely on ────────────────────────────────────────────────────────────────────────────
 *
 * src/uses/detect.ts  (pure)
 *   detectToolUse(toolName: string, input: unknown): UseRef[]      input = object, or the JS string of codex `exec`,
 *                                                                  or the patch string of `apply_patch`
 *   detectInjected(text: string): UseRef[]
 *   detectTyped(text: string): UseRef[]
 *   normalizeName(raw: string): { kind: RefKind; name: string } | null
 *   Ref order inside one result is free. One tool call / one hook block gives one ref per item.
 *   Path argument keys: file_path (claude, zcode, grok write), Path (agy), path (hermes, pi), filePath (opencode),
 *   target_file (grok read_file), AbsolutePath / Path (view_file), paths[] (read_multiple_files).
 *   A1.3: `<command-name>x` and a leading `/x` give kind `any` (`pi:x` stays `cmd`).
 *   skill_manage{name} -> kind `skill`, how `edit`.
 *
 * src/uses/jsonl.ts  (sync)
 *   export interface FileState { size: number; offset: number; head: string; tail: string;
 *                                sessionId: string | null; cwd: string | null }
 *   readNewLines(file: string, state: FileState | null, needles: readonly string[],
 *                onRecord: (rec: Record<string, unknown>, state: FileState) => void): FileState
 *   The `state` given to onRecord is the object that is returned, so sessionId / cwd set there are kept.
 *
 * src/uses/ledger.ts  (sync)
 *   openUseLedger(path?: string): UseLedger
 *   add(events: UseEvent[]): void · commitFile(path: string, state: FileState, events: UseEvent[]): void
 *   fileState(path: string): FileState | null · events(since: string, until: string): UseEvent[]  (inclusive)
 *   oldest(agent: string, alias: string): string | null   = min(noted values, stored event ts); not the claude rule
 *   A3.1: UseSource.oldest of claude is a day; tests compare its first 10 characters only.
 *   A3.1c: the one rules row of the ledger holds USES_RULES_VERSION as TEXT.
 *   noteOldest(agent: string, alias: string, iso: string): void   keeps the smallest value
 *   close(): void
 *   USES_RULES_VERSION is stored as TEXT somewhere in the sqlite file (the tests rewrite it to force a re-read).
 *   `host` is not part of the key; the tests do not require the ledger to keep it.
 *   `loose` must survive the round trip.
 *
 * src/uses/readers.ts
 *   READERS: Record<agent, StoreReader>; agents: antigravity claude codex grok hermes opencode pi zcode
 *   discoverStores(home: string): StoreRef[]
 *   root: claude `<home>/.claude*\/projects` · codex `<home>/.codex*\/sessions` · antigravity
 *         `<home>/.gemini/antigravity*` (holds brain/) · hermes / zcode / opencode = the sqlite file ·
 *         pi / grok = the sessions dir
 *   alias: claude, codex = dir suffix or "main" · antigravity = dir name · hermes profile = `hermes-<name>` ·
 *          the fixed stores (~/.hermes/state.db, zcode, pi, grok, opencode) = "main"
 *   Reader events may carry host "" (collect stamps the host). project = basename of the record's cwd
 *   (stats resolveProject); agy without conversation_summaries.db = null.
 *
 * src/uses/catalog.ts
 *   loadCatalog(opts?: { home?: string }): CatalogEntry[]
 *   cmd-family = `<repo of the real prompts dir>/cmd-family/*.yml` (`family:` + `entries: - cmd:`).
 *
 * src/uses/report.ts  (pure)
 *   buildSkillsReport({ payloads, offline, catalog, window, generatedAt, kind? }): SkillsReport
 *   offline: { name: string; error: string; savedAt?: string }[]
 *     savedAt set = state "stale" (its saved payload is also in `payloads`); not set = state "offline".
 *   `kind` filters items and rows.
 *
 * src/uses/collect.ts
 *   collectLocalUses(home: string, host: string, window, opts?): UsesPayload                       (sync)
 *   collectFleetUses(config: Config, home: string, window, opts?: { runRemote?; now?: Date }): Promise<{ payloads, offline }>
 *   A3.2: now = the clock of the remote `--until` and of the 45-day floor (default new Date()).
 *   runRemote(host: HostEntry, args: string[]): Promise<{ exitCode, stdout, stderr }>
 *   Every path derives from `home`: ledger `<home>/.local/share/oas/uses.sqlite`, Slack links
 *   `<home>/.local/state/app-*\/ledger.sqlite3`, saved payloads `<home>/.cache/oas/uses/<host>.json`.
 *   Local payload first, then remotes in config order.
 *
 * src/cli/skills.ts  (same convention as runUsage: argv = parsed option record of bin/oas)
 *   runSkills(argv: Record<string, string | number | boolean>, io?: { out(s): void; err(s): void },
 *             deps?: { now?: Date;
 *                      collect?: (window: { since: string; until: string }) => Promise<{ payloads, offline }>;
 *                      catalog?: CatalogEntry[] }): Promise<number>
 *   With deps.collect + deps.catalog set, nothing is read from the home dir.
 *
 * Amendment A4, src/uses/mounts.ts
 *   export interface MountIo {
 *     mounts(): string | null;                                // text of /proc/self/mounts; null = not readable
 *     lstat(path: string): { isSymbolicLink(): boolean };     // throws like node (`code` ENOENT ...)
 *     readlink(path: string): string;
 *   }                                                         // default = readFileSync, lstatSync, readlinkSync
 *   isNetworkPath(path: string, io?: MountIo): boolean        // path is absolute
 *   useProject(cwd: string | null | undefined, io?: MountIo): string | null     // memo per cwd
 *   All lstat / readlink calls of both go through `io`; none is on or below a network mount point.
 *   collectLocalUses(home, host, window, { io? }) passes `io` on to the store discovery and the readers.
 *   The signatures of discoverStores / READERS are free: the tests reach A4.4 through collectLocalUses only.
 * ────────────────────────────────────────────────────────────────────────────────────────────────────────────
 */
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { UseEvent, UseHow, UseRef, RefKind } from "../../src/uses/types";

export const load = (rel: string): Promise<any> => import(`../../src/${rel}`);

/** 45 days back from NOW. */
export const NOW = new Date("2026-12-24T12:00:00.000Z");
export const WINDOW = { since: "2026-11-09T12:00:00.000Z", until: "2026-12-24T12:00:00.000Z" };
export const ALL_TIME = ["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"] as const;

export const PROMPT = "PROMPT-TEXT-4b7e";
export const SECRET = "sk-SECRET-2d8a";
export const LEAK = `${PROMPT} ${SECRET}`;

/** ISO on 2026-12-20 at 10:<mm>:<ss>. */
export const at = (mm: number, ss = 0): string =>
  `2026-12-20T10:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.000Z`;

const ENV_KEYS = ["HOME", "GROK_HOME", "OAS_NO_HOSTS"] as const;

/** Temp dir with an empty fake home; HOME points at it so that nothing can reach the real one. */
export function sandbox(): { root: string; home: string; done: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oas-red-")));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const prev = ENV_KEYS.map((k) => [k, process.env[k]] as const);
  process.env.HOME = home;
  delete process.env.GROK_HOME;
  delete process.env.OAS_NO_HOSTS;
  return {
    root,
    home,
    done: () => {
      for (const [k, v] of prev) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function writeText(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

export const jsonlText = (records: unknown[]): string => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

export const writeJsonl = (path: string, records: unknown[]): string => writeText(path, jsonlText(records));

export function appendJsonl(path: string, records: unknown[]): void {
  appendFileSync(path, jsonlText(records));
}

export function touch(path: string, iso: string): string {
  utimesSync(path, new Date(iso), new Date(iso));
  return path;
}

/** Replace `from` with `to` in every text cell of a sqlite file (schema-agnostic). Returns the changed cell count. */
export function retag(dbPath: string, from: string, to: string): number {
  const db = new Database(dbPath);
  let changed = 0;
  const tables = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all();
  for (const t of tables) {
    for (const c of db.query<{ name: string }, []>(`PRAGMA table_info("${t.name}")`).all()) {
      changed += db.run(
        `UPDATE "${t.name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE typeof("${c.name}") = 'text' AND instr("${c.name}", ?) > 0`,
        [from, to, from],
      ).changes;
    }
  }
  db.close();
  return changed;
}

// ------------------------------------------------------------------ refs / events
export const ref = (kind: RefKind, name: string, how: UseHow, loose = false): UseRef => ({ kind, name, how, loose });

/** Plain compare of NUL-joined keys, so that `abw` always sorts before `abw-remote`. */
const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (...parts: string[]): string => parts.join("\u0000");

export const sortRefs = (refs: UseRef[]): UseRef[] =>
  [...refs].sort((a, b) => byKey(key(a.name, a.kind, a.how), key(b.name, b.kind, b.how)));

export function use(over: Partial<UseEvent> = {}): UseEvent {
  return {
    host: "bhd-main4", agent: "claude", alias: "main", sessionId: "s1", ts: at(0), project: "proj-alpha",
    kind: "cmd", name: "spb-plan", how: "called", loose: false,
    ...over,
  };
}

export type Picked = Omit<UseEvent, "host">;

/** Events without host, in a stable order. */
export const pick = (events: UseEvent[]): Picked[] =>
  events
    .map(({ agent, alias, sessionId, ts, project, kind, name, how, loose }) => ({
      agent, alias, sessionId, ts, project, kind, name, how, loose,
    }))
    .sort((a, b) => byKey(key(a.ts, a.name, a.how, a.sessionId), key(b.ts, b.name, b.how, b.sessionId)));

// ------------------------------------------------------------------ hook marker (inject hook output)
export const skillPath = (name: string, base = "/nonexistent-oas/.agents/skills"): string => `${base}/${name}/SKILL.md`;
export const cmdPath = (name: string): string => `/nonexistent-oas/.pi/agent/prompts/${name}.md`;

/** Layout of a real UserPromptSubmit block: tag, location, file body, closing tag. */
export function markerBlock(name: string, path: string, match = `:cmd-pallet-${name}:`, extra: string[] = []): string {
  return [
    `<auto-injected-cmd-pallet-content: ${name}>`,
    `<location> ${path} (match: ${match})`,
    "---",
    `name: ${name}`,
    "description: invented",
    "---",
    `Body of ${name}.`,
    ...extra,
    `<auto-injected-cmd-pallet-content: ${name}/>`,
  ].join("\n");
}

// ------------------------------------------------------------------ mount table (A4)
/** `/proc/self/mounts` text: a local root, then one line per [mount point, type], blanks escaped as `\\040`. */
export const mountTable = (mounts: [string, string][]): string =>
  [["/", "ext4"] as [string, string], ...mounts]
    .map(([point, type], i) => `dev${i} ${point.replaceAll(" ", "\\040")} ${type} rw,relatime 0 0`)
    .join("\n") + "\n";

/** The recorded file calls on or below `point`. */
export const below = (calls: string[], point: string): string[] => calls.filter((c) => c === point || c.startsWith(`${point}/`));
