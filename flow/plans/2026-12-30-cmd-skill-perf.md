# Cost, time and age of commands and skills: Implementation Plan (rev 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- Method: `superpower-writing-plans` (spb family) with the `_single-authority` gate.
- Ask: Slack #bhd-notes thread `1798112018.298829` (BN-141, round 2). Round 1 plan: `flow/plans/2026-12-24-cmd-skill-use.md` (live).
- Worktree · Branch · Base: `/data/c4t/dev/worktrees/oas-skill-perf` · `feat/skill-perf` · f276ca6. Second repo `cli-agent-cmd`: `/data/c4t/dev/worktrees/cli-agent-cmd-usage-perf` · `feat/usage-perf` · c1ec9de.

**Goal:** show what each command and skill costs an agent to load (time, tool calls, model requests, tokens, normalised price), set against what the always-present list costs; show use against all sessions; show what was created in the last 7 / 14 / 30 days.

**Architecture:** a second, separate pass of `oas skills` over the transcripts records "load steps" and per-day totals in own tables of the use ledger. The hub groups steps into loads, prices them with one fixed rate, and adds `perf` + `active` to the report. The page gets two views (Cost, New), a measure switch, longer colour scale and row tints. The use counts of round 1 do not change.

**Tech Stack:** Bun + TypeScript + bun:sqlite; Python 3 stdlib + vanilla JS. No new dependency.

**Spec:** `flow/intentions/2026-12-30-cmd-skill-perf.md` + the shapes in "Contract" below.

## User words (ids used below)
- [U1] "how long do it takes for agent need to be able to read that cmd / skill (for cmd , it most likely will be need to have 2-3 queries)"
- [U2] "how long do it accumulated or distribute. This stats will be later on to compare about the cost of putting these else where for quickly / cheaper to load."
- [U3] "skill usually took only 1-2 tools use. cmd usually tool more. BUT skill always use the global context to describe when to invoke it. Cmd do not. Measure amount of time + price (of ticket for these)."
- [U4] "Just nomalize all of the token , consider all model / herness is having same."
- [U5] "Make the stats like of: total use vs total session to make it more normalize for me"
- [U6] "make it to have 100+ 200+ 500+ as well , not just stop the color pallet as 10+"
- [U7] "cmd vs skill row: make it different background color."
- [U8] "make it easier to view what cmd pallet created during last 30 / 14 / 7 days as well"
- [U9] "sync the latest data for me" (done 2026-12-30T05:15Z; done again at deploy)

## Global Constraints
- Metadata only in ledger, payload, report, page: no prompt text, tool result text, title or secret. Sizes, times, names, ids only.
- One price for every model and harness [U4]: rates of `claude-opus-5-5` from the vendored table through `loadPrices` + `priceRow` (`src/usage/price.ts`); tokens = characters / 4.
- What is not measured is shown as not measured, never as 0.
- A failure of the new pass never removes the round 1 report: `perf` is then null and one stderr line names the cause.
- Every source file under 400 lines; `bin/oas` is not touched.

## Baseline (measured on main4, 2026-12-30)
- B1 Uses since 2026-11-15 by harness (called + read): claude 7,630, codex 2,369, hermes 1,767, agy 244, zcode 52. The first three hold 98 %. agy times have whole seconds only; both agy and zcode stay unmeasured [stated on the page].
- B2 Claude `Skill` gives a result of about 30 characters at once; the body comes in the next `user` record with `isMeta` and `sourceToolUseID` = id of the call.
- B3 The tool itself is fast (p50: Skill 0.05 s, cmd_get 0.02 s, Read 0.01 s, Bash 0.30 s). The time to load is the model request that makes the call.
- B4 Claude Code also lists commands in every session (attachment `skill_listing`): 1,381 of 1,520 lines and about 170,000 of 215,000 characters are `pi:` lines; 743 of those are files under `_references` / `_script`, not commands. The list is sent again after compaction and as small deltas.
- B5 Codex lists skills by name in a developer message ("### Available skills"), hermes in `system_prompts.prompt` (`<available_skills>`), by `sessions.system_prompt_hash`.
- B6 Claude: `message.usage` holds input + cache_read + cache_creation of the request; `compact_boundary` is a `system` record. Codex: `event_msg token_count` closes a request (`info.last_token_usage.input_tokens`); `compacted` is a record type. Hermes has no per-request context.
- B7 600 newest claude transcripts: 901 reads of `_references` files, 142 of files inside skill folders, 2 cmd searches by tool. Requests per transcript: main p50 29, mean 109; sub-agent p50 21, mean 42.
- B8 2,500 newest claude transcripts, 95,377 message ids: none is in two files, so a fork is not counted twice today.
- B9 Claude transcripts on main4: 17,003 files, 37 GB. One first pass takes about the time of round 1 (5-7 min); later runs read changed files only.

## Capability ledger
| capability (verb+object) | every existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| find an item in a tool call | `src/uses/detect.ts::detectToolUse` (walker shared with `src/stats/extract`) | 1 | same walker; new exported view `detectLoads` over it | - |
| keep per-file facts of a transcript | `src/uses/ledger.ts` (uses) | 1 | same sqlite file, own tables in `src/uses/perf-ledger.ts` (other key, other rules version) | - |
| read complete JSONL lines in chunks | `src/uses/jsonl.ts::readNewLines` | 1 | `readNewLines` split: its chunk loop becomes exported `eachLine`, used by both | - |
| price tokens | `src/usage/price.ts` | 1 | same | - |
| count model requests of a transcript | `src/usage/claude.ts` (3.5 min per run, no link to a load) | 1 | stays; the new pass counts ids while it reads, no second store | - |
| show use per item | kit `usage_heatmap` | 1 | same, extended | - |

## Test ledger
| new test | old tests it overlaps | merge target | consolidate ticket |
|---|---|---|---|
| `test/uses/detect-loads.test.ts` (same tool calls, refs and searches) | `test/uses/detect*.test.ts` (same walker, uses only) | both stay: other output, other rule version | BN-141 |
| `test_usage_heatmap.py` levels 100+/200+/500+ | same file, the tests of the 5 level legends | same file: the old level assertions are replaced | BN-141 |

## Family table
| family | N seen | evidence |
|---|---|---|
| load reader per harness | 3 | B1 |

## Family design
- (a) unified set: turn one transcript into requests, load steps, lists and active days.
- (b) interface (`src/uses/perf-read.ts`):
```ts
/** What the readers hand to the common tracker, in file order. */
export type Fact =
  | { t: "input"; ts: string }                                            // user text, tool result: the model waits for nothing else
  | { t: "request"; id: string; ts: string; ctx: number | null }          // first record of a model request; a repeated id is ignored
  | { t: "call"; id: string; request: string; loads: LoadRef[] }          // every tool call; loads = [] for other calls
  | { t: "result"; id: string; ts: string; chars: number }
  | { t: "body"; id: string; chars: number }                              // claude Skill body, replaces the result size
  | { t: "inline"; ts: string; kind: RefKind; name: string; chars: number }
  | { t: "list"; cmd: Size; ref: Size; skill: Size }                      // Size = { lines: number; chars: number }
  | { t: "compact" };
export interface PerfReader { files(store: StoreRef): string[]; facts(line: string): Fact[]; meta(file: string): ThreadMeta }
export function trackThread(facts: Iterable<Fact>, meta: ThreadMeta): ThreadPerf;   // pure
```
- (c) variants: `claudeFacts`, `codexFacts` (`src/uses/perf-claude.ts`, `perf-codex.ts`), `hermesFacts` (`perf-hermes.ts`, rows of one session instead of lines).
- (d) common: `trackThread`, `eachLine`, `detectLoads`.
- (e) registry: `PERF_READERS: Record<string, …>` in `perf-read.ts`; one new harness = one file + one line.

## Contract (`src/uses/perf-types.ts`, frozen)
```ts
export const PERF_RULES_VERSION = "perf-1";
export const MAX_WAIT_MS = 600_000;           // longer = a person or a queue was waited for: not measured
export const SAME_LOAD_MS = 600_000;          // a further read of the same item within this time is the same load
export const SEARCH_BEFORE_MS = 120_000;      // a search counts for the next item loaded within this time
export type LoadTarget = "item" | "ref" | "search";
export type LoadRoute = "tool" | "file" | "inline";
/** item: as detectToolUse (called | read). ref: name = "_references/…" | "_script/…" (kind cmd) or "<skill>/<path>" (kind skill). search: name "". */
export interface LoadRef { target: LoadTarget; kind: RefKind; name: string; route: Exclude<LoadRoute, "inline"> }

export interface LoadStep {
  agent: string; alias: string; sessionId: string;
  thread: string;                 // transcript id; a sub-agent has its own
  ts: string;                     // when the wait began
  target: LoadTarget; kind: RefKind; name: string; route: LoadRoute;
  waitMs: number | null;          // last input before the request -> result of the call; null = no result or > MAX_WAIT_MS
  share: number;                  // part of the request: 1 / (tool calls in it × targets in the call); inline 0
  calls: number;                  // part of the call: 1 / targets in it; inline 0
  chars: number | null;           // part of the text that came back
  ctx: number | null;             // context tokens of the request
  after: number;                  // later requests of the thread up to the next compaction (the text is sent again with each)
}
/** Sums over threads that started on `day`. chars = every sending; carried = chars × later requests up to compaction. */
export interface ListSum { lines: number; chars: number; carried: number }
export interface ThreadSum {
  agent: string; alias: string; day: string; threads: number; listed: number; requests: number;
  cmd: ListSum; ref: ListSum; skill: ListSum;
}
/** One session with a record on one UTC day; every harness. */
export type ActiveDay = [agent: string, alias: string, sessionId: string, day: string];
export interface PerfPayload { steps: LoadStep[]; threads: ThreadSum[]; active: ActiveDay[] }
// UsesPayload gains `perf?: PerfPayload | null` (absent = an older oas).

export interface LoadRow {
  kind: ItemKind; name: string; host: string; agent: string; alias: string; sessionId: string; day: string;
  route: LoadRoute;               // of the first item step
  calls: number; requests: number; searches: number; refs: number;     // calls, requests = sums of the shares
  waitMs: number | null;          // sum over the distinct requests of the load; null = one of them is not measured
  waitShareMs: number | null;     // its part of those waits (R4); this one is summed for total time
  tokens: number;                 // all text of the load
  usd: { text: number; requests: number; kept: number };
}
export interface PerfReport {
  rates: { model: string; readUsd: number; writeUsd: number; charsPerToken: 4 };   // USD per token
  ctxTokens: number;              // median context of a measured request; used where a harness gives none
  loads: LoadRow[];
  lists: { host: string; agent: string; group: "cmd" | "ref" | "skill"; threads: number; listed: number; requests: number;
           linesPerThread: number; tokensPerThread: number; usd: { text: number; kept: number } }[];
  loose: { refs: number; searches: number; tokens: number; usd: number };          // steps that belong to no item
  unmeasured: string[];           // harnesses with uses in the window and without a perf reader
  missing: string[];              // machines without perf data
}
// SkillsReport gains `perf: PerfReport | null` and
// `active: { host: string; agent: string; day: string | null; sessions: number }[]`  (day null = distinct in the window)
```

Rules:
- R1 Price of a load [U3][U4]: `text` = tokens × write rate. `requests` = Σ context × share × read rate (what the extra model requests cost). `kept` = Σ tokens × `after` × read rate (the text stays in the context). Output tokens are not counted (stated on the page).
- R2 Price of a list: `text` = sent tokens × write rate; `kept` = carried tokens × read rate. Lists and loads use the same three terms, so they can be compared.
- R3 Loads: steps of one thread by time. An item step opens a load, or continues the open load of the same item within `SAME_LOAD_MS` of its last step. A search goes to the next item load of the thread that starts within `SEARCH_BEFORE_MS`. A `ref` of a skill goes to the last load of that skill in the thread. A `ref` of a cmd goes to the latest earlier load in the thread whose item (1) names that file, else (2) names its folder, else (3) has the folder as its family or name prefix (`<folder>` or `<folder>-…`). (1) and (2) use the text of the catalog file on the hub. No match = `loose`.
- R4 A request that loads two items is waited for once: total time sums `waitShareMs`; the time of one load (p50, p90, spread) uses the full `waitMs`. `waitShareMs` = Σ over its steps of waitMs × share of all load steps of that request that belong to this load.
- R5 `inline` = text that was in the context without a tool call: hook marker blocks and the expansion after `<command-name>`. waitMs 0, share 0, calls 0. It shows what "already there" costs [U2].
- R6 Names resolve with the resolver of round 1 (`report.ts::resolver`, now exported); unknown names are left out of `loads` and counted in `loose`.
- R7 `edit` and `scan` uses are no loads. A load that round 1 leaves out as maintenance (read before an edit in the same session) stays in the cost: it was paid. The page says so.
- R8 `active` unions the sessions of the new pass with the sessions of the use events of the window, so a share is never above 100 %.
- R9 A perf file row is `(path, rules, size, mtime)`. Same size + mtime + rules = not opened. Else the file is read whole and its rows are replaced in one transaction. Rows of a deleted file stay.
- R10 Agents without a perf reader give active days only: JSONL stores from `"timestamp"|"created_at"` of each line, DB stores by one query per run.

## Page contract (kit `usage_heatmap`, all new keys optional)
```
groups[].tint     : "a" | "b"    row background, light + dark                                   [U7]
active            : [{day|null, dims, count}]   sessions per day / in the period                 [U5]
perf.loads        : [{item, ref, day, dims, route, calls, requests, searches, refs, wait, waitShare, tokens, usd:[text, requests, kept]}]
perf.lists        : [{group, label, dims, threads, listed, lines, tokens, usd:[text, kept]}]
perf.rates, perf.notes : [text]
```
- Views: Heatmap · By harness · Least used · **New** · **Cost**. Hash keeps view, measure, days.
- **Measure switch** on the heatmap [U5]: Sessions (as today) · Uses · % of sessions. The row total follows it. A line above the grid gives: sessions with a use / all sessions, uses, uses per session. The drawer gives sessions, uses, uses per session, share of all sessions.
- **Levels** [U6]: 1 · 2 · 3–4 · 5–9 · 10–99 · 100–199 · 200–499 · 500+, in heatmap and by-harness. % levels: <1 · 1–2 · 2–5 · 5–10 · 10–25 · 25–50 · 50–75 · 75+. Five steps of the present hue, then three of a second hue; checked with `validate_palette.js`, light and dark. Legend above the grid.
- **Tint** [U7]: every row of heatmap, by-harness, least used, new, cost carries its group tint; a legend names both.
- **New** [U8]: switch 7 / 14 / 30 days with the count in each button, default 30; newest first, grouped by date; name, family, description, sessions and uses so far. Counted back from the time of the report; a renamed item keeps its first date. Commands and Skills filter works here too.
- **Cost** [U1][U2][U3]: (1) one table with columns Commands / Skills: loads, tool calls per load (p50, mean), model requests per load, time per load p50 / p90, total time, tokens per load, price per load; price of the list per session; price of list + loads per use. (2) lists table: group, lines, tokens per session, price in the period; "files that are not commands" is a row of its own. (3) spread of the time per load, commands and skills: <5 s, 5–10, 10–30, 30–60 s, 1–2, 2–5, 5–10 min. (4) route table: by name, from file, already in context. (5) per item table, sortable: loads, tool calls, time p50, p90, total, tokens, price; opens the drawer. (6) notes: rates, chars / 4, what is not measured.
- Filters (kind, harness, machine, search) act on every view.

## Failure modes
| what | effect | guard |
|---|---|---|
| old oas on a peer | no `perf` in its answer | `missing` names it, page note |
| first pass longer than the ssh limit (300 s) | peer shows stale | run by hand once per machine at deploy |
| transcript written while read | half line | only complete lines; next run reads again |
| a wait for a person inside a request | false long load | `MAX_WAIT_MS` → null, counted in "not measured" |
| hub text of an item differs from what was read then | wrong ref owner | rule 3 by family; rest is `loose`, shown |

Rollback: revert the merge commits, `git pull` in the installs, start the timer unit once. The new tables are ignored by the old code.

## Tasks
RED and GREEN are different agents. Tests run in pueue group `oas:test`.
- [ ] T1 RED reader (agent A): `test/uses/detect-loads.test.ts` (refs in Read / Bash / codex exec, search tools and `rg|grep|fd|find|ls|eza` over a cmd or skill root, `detectToolUse` output unchanged), `perf-track.test.ts` (wait, share, after, compaction, inline, body size, no result, > 10 min), `perf-claude.test.ts`, `perf-codex.test.ts` (sub-agent prefix skipped by ordinal), `perf-hermes.test.ts`, `perf-ledger.test.ts` (R9), `perf-report.test.ts` (R1-R8 with hand-made numbers), `perf-collect.test.ts` (payload, peer without perf, broken pass → null). Commit.
- [ ] T2 GREEN reader (agent B): the files above. Whole suite + typecheck green. Commit.
- [ ] T3 RED page (agent C): `test_usage_heatmap.py`, `test_build.py`; browser checks of filters, levels, tints, New counts at the day edge, Cost sums. Commit.
- [ ] T4 GREEN page (agent D). Commit.
- [ ] T5 Check by an independent counter (agent E, no access to the code of T2): 40 transcripts (20 claude incl. 5 sub-agents, 12 codex, 8 hermes sessions): loads, wait, requests, list sizes. Every difference explained or fixed.
- [ ] T6 @V on work; PRs; merge; tests again on main.
- [ ] T7 Deploy: `~/.oas` on main4, main2, pad1; first pass by hand on each; page rebuilt by the timer unit; screenshots 1320 + 390 px, light + dark, read; HTTP 200 from another machine; board entry; docs (`oas-use.md`, `illustrate-context.md`, kit README, CHANGELOG).

## Acceptance
| id | check |
|---|---|
| A1 [U1][U3] | Cost view shows calls, requests, time p50 / p90 for commands and for skills, from T5-checked numbers |
| A2 [U2] | total time, spread, and the "already in context" route are on the page |
| A3 [U3][U4] | list price and load price in one table, one rate for all, rate named |
| A4 [U5] | measure switch; share of all sessions per item |
| A5 [U6][U7] | 8 levels incl. 100+, 200+, 500+; tint per kind; both palettes pass the validator |
| A6 [U8] | New view counts for 7 / 14 / 30 equal a count from `addedAt` of the report |
| A7 | round 1 counts (items, sessions, uses) equal before and after for a fixed window on the same ledger |
| A8 [U9] | page generated on the deploy day, 3 machines live |

## Assumptions
- [A1] "price (of ticket for these)" is read as the token price.
- [A2] A list is written to the cache once per sending; a cache shared between sessions would make it cheaper. Upper bound, stated on the page.
