# Cost, time and age of commands and skills: Implementation Plan (rev 6)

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
- Every TypeScript, CSS and JS source file under 400 lines, every test file under 620; `bin/oas` is not touched.
- **No file call on a network disk** (round 1 A4): a store with `network: true` from `discoverStores` is not opened by the new pass, its source is listed in `perf.unread`; cwd values go through `useProject`.
- Time, tool calls and requests of a load are measured on loads that needed a tool call. Text that was already in the context is shown apart and never lowers those numbers (R5).

## Baseline (measured on main4, 2026-12-30)
- B1 Uses since 2026-11-15 by harness (called + read): claude 7,630, codex 2,369, hermes 1,767, agy 244, zcode 52 on main4. Over all machines agy has 1,892 (10 %), most of them on main2. agy times have whole seconds only; both agy and zcode stay unmeasured [stated on the page].
- B2 Claude `Skill` gives a result of about 30 characters at once; the body comes in the next `user` record with `isMeta` and `sourceToolUseID` = id of the call.
- B3 The tool itself is fast (p50: Skill 0.05 s, cmd_get 0.02 s, Read 0.01 s, Bash 0.30 s). The time to load is the model request that makes the call.
- B4 Claude Code also lists commands in every session (attachment `skill_listing`): 1,381 of 1,520 lines and about 170,000 of 215,000 characters are `pi:` lines; 743 of those are files under `_references` / `_script`, not commands. The list is sent again after compaction and as small deltas.
- B5 Codex lists skills by name in a developer message ("### Available skills"), hermes in `system_prompts.prompt` (`<available_skills>`), by `sessions.system_prompt_hash`.
- B6 Claude: `message.usage` holds input + cache_read + cache_creation of the request; `compact_boundary` is a `system` record. Codex: `event_msg token_count` closes a request (`info.last_token_usage.input_tokens`); `compacted` is a record type. Hermes has no per-request context.
- B7 600 newest claude transcripts: 901 reads of `_references` files, 142 of files inside skill folders, 2 cmd searches by tool. Requests per transcript: main p50 29, mean 109; sub-agent p50 21, mean 42.
- B8 Copied transcripts exist: 42 record groups of the use ledger are in more than one session; in the 28 transcripts involved 639 of 4,794 message ids are in two or more files (@V count). So requests and calls are owned by one file (R11).
- B9 Claude transcripts on main4: 17,003 files in one store, 37 GB (21,117 files, 40 GB in all stores); main2 6 GB claude + 2.5 GB codex; pad1 2.7 GB. The time of the first pass is not known; it is measured at T7 and run by hand per machine. Later runs read changed files only.
- B10 `slack-usage`: 4,611 of about 5,100 sessions are codex sessions on main2 in the project slack-configuration on 2026-12-20 and 21. A count without the number of all sessions misleads; this is why [U5] matters.
- B11 Codex: `token_count` comes after the calls of its request (11,188 of 11,188). Claude: 90 `ToolSearch` calls for the cmd tools against 110 `cmd_get` / `cmd_palette` loads in 4,000 transcripts; 25 loads were followed by a read of their saved, oversized output.
- B12 grok records have no time (0 of 38 files).

## Capability ledger
| capability (verb+object) | every existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| find an item in a tool call | `src/uses/detect.ts::detectToolUse` (walker shared with `src/stats/extract`) | 1 | same walker; new exported view `detectLoads` over it | - |
| keep per-file facts of a transcript | `src/uses/ledger.ts` (uses) | 1 | same sqlite file, own tables in `src/uses/perf-ledger.ts` (other key, other rules version) | - |
| read complete JSONL lines in chunks | `src/uses/jsonl.ts::readNewLines` | 1 | `readNewLines` split: its chunk loop becomes exported `eachLine`, used by both | - |
| price tokens | `src/usage/price.ts` | 1 | same | - |
| read id + context of one claude request record | `src/usage/claude.ts::parseLine` | 1 | its record part becomes exported `claudeRequest(rec)`; `parseLine` and the new reader call it | - |
| read a codex `token_count` record | `src/usage/extract-db.ts::rolloutTurns` | 1 | its record part becomes exported `tokenCount(rec)` (total + last); `rolloutTurns` and the new reader call it | - |
| read hermes messages | `src/uses/readers-db.ts::readHermes` | 1 | its call parsing becomes exported `hermesCalls(tool_calls)`; both use it | - |
| list lines -> cmd / ref / skill | none | 0 | `src/uses/perf-lists.ts` | - |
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
- (b) interface (`src/uses/perf-types.ts`), one stateful reader per transcript:
```ts
export interface Size { lines: number; chars: number }
export type Fact =
  | { t: "input"; ts: string }                                   // user text or any tool result: the model can go on
  | { t: "request"; id: string; ts: string }                     // first record of a model request; a repeated id is ignored
  | { t: "ctx"; id: string; tokens: number }                     // context of that request; may come after its calls (codex)
  | { t: "call"; id: string; request: string; loads: LoadRef[] } // every tool call; loads = [] for other calls
  | { t: "result"; id: string; ts: string; chars: number; saved: string | null }  // saved = file of an oversized result
  | { t: "body"; id: string; chars: number }                     // claude Skill body: replaces the size of the result
  | { t: "inline"; ts: string; kind: RefKind; name: string; chars: number }
  | { t: "list"; cmd: Size; ref: Size; skill: Size }
  | { t: "compact" };
export interface ThreadMeta { agent: string; alias: string; sessionId: string; thread: string }
export interface ThreadPerf { steps: LoadStep[]; day: string | null; requests: number; listed: boolean;
                              cmd: ListSum; ref: ListSum; skill: ListSum }
export interface FactReader { push(rec: Record<string, unknown>): void; end(): { meta: ThreadMeta; facts: Fact[]; days: string[] } }
export type OpenReader = (file: string, store: StoreRef) => FactReader;         // sees file name + first line (sub-agent, ordinal)
/** Pure. `foreign` = request ids that another file owns (R11). */
export function trackThread(meta: ThreadMeta, facts: Fact[], foreign: ReadonlySet<string>): ThreadPerf;
```
  Codex request id = `<thread>#<n>`: a request opens at the first model record after an input and closes at `token_count`.
- (c) variants: `perf-claude.ts`, `perf-codex.ts` (`OpenReader`); `perf-hermes.ts` pushes the rows of one session through the same `FactReader`, request id = `<sessionId>:<message id>` (message ids restart in every `state.db`).
- (d) common: `perf-track.ts::trackThread`, `jsonl.ts::eachLine`, `detect.ts::detectLoads`, `perf-lists.ts::listSizes`.
- (e) registry: `PERF_READERS: Record<string, …>` in `perf-read.ts`; one new harness = one file + one line.

## Contract (`src/uses/perf-types.ts`, frozen)
```ts
export const PERF_RULES_VERSION = "perf-1";
export const MAX_WAIT_MS = 600_000;           // longer = a person or a queue was waited for: not measured
export const SAME_LOAD_MS = 600_000;          // a further read of the same item within this time is the same load
export const SEARCH_BEFORE_MS = 120_000;      // a search counts for the next item loaded within this time
export type LoadTarget = "item" | "ref" | "search";
/** "saved" = a read of a saved, oversized result (name = its path): trackThread turns it into a further step of that load, or drops it. */
export type LoadRoute = "tool" | "file" | "inline";
/** item: as detectToolUse (called | read). ref: name = "_references/…" | "_script/…" (kind cmd) or "<skill>/<path>" (kind skill). search: name "". */
export interface LoadRef { target: LoadTarget | "saved"; kind: RefKind; name: string; route: Exclude<LoadRoute, "inline"> }

export interface LoadStep {
  agent: string; alias: string; sessionId: string;
  thread: string;                 // transcript id; a sub-agent has its own
  request: string | null;         // id of the model request; null = inline
  ts: string;                     // when the wait began
  target: LoadTarget; kind: RefKind; name: string; route: LoadRoute;
  waitMs: number | null;          // last input before the request -> result of the call; null = no result or > MAX_WAIT_MS
  share: number;                  // part of the request: 1 / (tool calls in it × targets in the call); inline 0
  calls: number;                  // part of the call: 1 / targets in it; inline 0
  chars: number | null;           // part of the text that came back
  ctx: number | null;             // context tokens of the request
  after: number;                  // requests that send the text again: those after the first request that got it, up to the next compaction
}
/** Sums over threads that started on `day`. chars = every sending; carried = chars × later requests up to compaction. */
export interface ListSum { lines: number; chars: number; carried: number }
export interface ThreadSum {
  agent: string; alias: string; day: string; threads: number; listed: number; requests: number;
  cmd: ListSum; ref: ListSum; skill: ListSum;
}
/** One session with a record on one UTC day; every harness. */
export type ActiveDay = [agent: string, alias: string, sessionId: string, day: string];
export interface PerfPayload { steps: LoadStep[]; threads: ThreadSum[]; active: ActiveDay[]; unread: string[] /* "<agent>:<alias>" */ }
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
  unread: string[];               // "<agent> on <host>": store on a network disk or failed
  leftOut: { host: string; agent: string; alias: string; from: string; sessions: number }[];   // stores whose proven evidence starts inside the window (R8)
  missing: string[];              // machines without perf data
}
// SkillsReport gains `perf: PerfReport | null` and
// `active: { host: string; agent: string; day: string | null; sessions: number }[]`  (day null = distinct in the window), both after the cut of R8. `UseRow` gains `counted: boolean` (false = its day is before that start): the page leaves such rows out of shares only.
```

Rules:
- R1 Price of a load [U3][U4]: `text` = tokens × write rate. `requests` = Σ context × share × read rate (what the extra model requests cost). `kept` = Σ tokens × `after` × read rate (the text stays in the context). Output tokens are not counted (stated on the page).
- R2 Price of a list: `text` = sent tokens × write rate; `kept` = carried tokens × read rate. Lists and loads use the same three terms, so they can be compared.
- R3 (example: request A holds Read(cmd x) waiting 8 s, Bash(cmd y) waiting 9 s and one other call) A waited 9 s: the wait of a request = the longest wait of its load calls. Loads: steps of one thread by time. An item step opens a load, or continues the open load of the same item within `SAME_LOAD_MS` of its last step. A search goes to the next item load of the thread that starts within `SEARCH_BEFORE_MS`. A `ref` of a skill goes to the last load of that skill in the thread. A `ref` of a cmd goes to the latest earlier load in the thread whose item (1) names that file, else (2) names its folder, else (3) has the folder as its family or name prefix (`<folder>` or `<folder>-…`). (1) and (2) use the text of the catalog file on the hub. No match = `loose`.
- R4 The wait of a load = Σ over its distinct requests of the request wait (R3): x 9 s, y 9 s. It feeds p50, p90 and the spread. `waitShareMs` = Σ of request wait × (`share` of the steps of this load in it ÷ `share` of all load steps in it): x 4.5 s, y 4.5 s. It feeds the total time, so a request is counted once. One request without a measure → both null for that load.
- R5 `inline` = text that was in the context without a tool call: hook marker blocks and the expansion after `<command-name>`. It is a load of its own kind: route `inline`, wait null, calls 0, requests 0. Tables of time, calls, requests and spread use loads with route `tool` or `file` only; inline loads appear in the route table and in the token and price sums. A tool call that opens the same item afterwards starts a second load with its own route: the text was paid twice. An item step never continues an inline load.
- R6 Names resolve with the resolver of round 1 (`report.ts::resolver`, now exported); unknown names are left out of `loads` and counted in `loose`.
- R7 `edit` and `scan` uses are no loads. A load that round 1 leaves out as maintenance (read before an edit in the same session) stays in the cost: it was paid. The page says so.
- R8 `active` unions the sessions of the new pass with the sessions of the use events of the window, so a share is never above 100 %. Shares count from the start of proven evidence of each store (`host`, `agent`, `alias`: its `sources[].oldest`): sessions of that store on earlier days are left out of both numbers, before `active` is summed (days and whole period). A new store with one use changes nothing for another store. Share = distinct sessions of the rows with `counted` ÷ `active`.
- R8b (@V notes on rev 4) Rows of a machine without perf data get `counted: false`; its share is "not measured". Uses per session take `counted` rows only. Where `active` is 0 or missing, a share is "not measured", never 0 % or 100 %.
- R11 Copies: the ledger keeps one owner file per request id (`perf_ids(id INTEGER PRIMARY KEY /* 64-bit hash */, file INTEGER)`). Files of a run are read in order of birth time; the first writer owns. Requests of another owner, their calls, results and lists before them are dropped before sums and steps. Owner rows stay when the file is deleted. Claude ids are hashed as they are, so real copies meet; codex and hermes ids carry their session. A file whose requests are all owned elsewhere adds nothing, not even to `threads`.
- R12 Window: `steps` by `ts`, `threads` by `day`, `active` by day; applied by `cut()` to a peer's answer and by the hub to its own.
- R13 A `ToolSearch` whose query names `cmd_get`, `cmd_search`, `cmd_list`, `cmd_palette` or `cmd-pallet` is a `search`. A read of the saved oversized output of a load belongs to that load.
- R14 List lines: `pi:<name>` without a further `:` and not starting with `_` = cmd; every other `pi:` line = ref (a file below the prompts folder, no command); all other lines = skill. Codex lines and hermes `<available_skills>` lines = skill.
- R9 A perf file row is `(path, rules, size, mtime)`. Same size + mtime + rules = not opened. Else the file is read whole and its rows are replaced in one transaction. Rows of a deleted file stay.
- R10 Agents without a perf reader give active days only: JSONL stores from `"timestamp"|"created_at"` of each line, DB stores by one query per run. A file without any time (grok) counts on the day of its mtime.

## Page contract (kit `usage_heatmap`, all new keys optional)
```
groups[].tint     : "a" | "b"    row background, light + dark                                   [U7]
active            : [{day|null, dims, count}]   sessions per day / in the period                 [U5]
perf.loads        : [{item, ref, day, dims, route, calls, requests, searches, refs, wait, waitShare, tokens, usd:[text, requests, kept]}]
perf.lists        : [{group, label, dims, threads, listed, lines, tokens, usd:[text, kept]}]
perf.rates, perf.notes : [text]
records[].counted : false = outside proven evidence, left out of shares only
records[].uses    : typed + called + read, for the measure Uses
```
File structure (kit, inlined into one page by `usage_heatmap.py`; the output stays one self-contained file):
| file | holds |
|---|---|
| `usage_heatmap.page.html` | markup only (< 60 lines) |
| `usage_heatmap.css` | styles, both themes, palette |
| `usage_heatmap.js` | data, state, counting, start |
| `usage_heatmap.controls.js` | filters, switches, notices |
| `usage_heatmap.drawer.js` | drawer, copy to clipboard |
| `usage_heatmap.views.js` | heatmap, by harness, least used, New |
| `usage_heatmap.cost.js` | Cost view |
| `test_usage_heatmap.py` / `test_usage_heatmap_views.py` | present tests / New, measure, levels, tints, Cost |
| `illustrate-usage/build.py`, `perf_spec.py` | report → spec; the new blocks in `perf_spec.py`; tests `test_build.py`, `test_perf_spec.py` |
- Views: Heatmap · By harness · Least used · **New** · **Cost**. Hash keeps view, measure, days.
- **Measure switch** on the heatmap [U5]: Sessions (as today) · Uses · % of sessions. The row total follows it. A line above the grid gives: sessions with a use / all sessions, uses, uses per session. The drawer gives sessions, uses, uses per session, share of all sessions.
- **Levels** [U6]: 1 · 2 · 3–4 · 5–9 · 10–99 · 100–199 · 200–499 · 500+, in heatmap and by-harness. % levels: <1 · 1–2 · 2–5 · 5–10 · 10–25 · 25–50 · 50–75 · 75+. Five steps of the present hue, then three of a second hue; checked with `validate_palette.js`, light and dark. Legend above the grid.
- **Tint** [U7]: every row of heatmap, by-harness, least used, new, cost carries its group tint; a legend names both.
- **New** [U8]: switch 7 / 14 / 30 days with the count in each button, default 30; newest first, grouped by date; name, family, description, sessions and uses so far. Counted back from the time of the report; a renamed item keeps its first date. Items without a known date (6 today) are counted in one line, not listed as new. Commands and Skills filter works here too.
- **Cost** [U1][U2][U3]: (1) one table with columns Commands / Skills: loads, tool calls per load (p50, mean), model requests per load, time per load p50 / p90, total time, tokens per load, price per load; price of the list per session; price of list + loads per use. (2) lists table: group, lines, tokens per session, price in the period; "files that are not commands" is a row of its own. (3) spread of the time per load, commands and skills: <5 s, 5–10, 10–30, 30–60 s, 1–2, 2–5, 5–10 min. (4) route table: by name, from file, already in context. (5) per item table, sortable: loads, tool calls, time p50, p90, total, tokens, price; opens the drawer. (6) notes: rates, chars / 4, output tokens left out, loads that were not measured (count), harnesses and stores that were not read, stores with a late start (`leftOut`).
- Filters (kind, harness, machine, search) act on every view.

## Failure modes
| what | effect | guard |
|---|---|---|
| old oas on a peer | no `perf` in its answer | `missing` names it, page note |
| first pass, or a bump of `PERF_RULES_VERSION`, longer than the ssh limit (300 s) | peer shows stale | run by hand once per machine; stated beside the constant and in the guide |
| store on a network disk (pi on main2, 25,887 files) | hang | constraint above + RED case |
| transcript written while read | half line | only complete lines; next run reads again |
| a wait for a person inside a request | false long load | `MAX_WAIT_MS` → null, counted in "not measured" |
| hub text of an item differs from what was read then | wrong ref owner | rule 3 by family; rest is `loose`, shown |

Rollback: revert the merge commits, `git pull` in the installs, start the timer unit once. The new tables are ignored by the old code.

## Tasks
RED and GREEN are different agents. Tests run in pueue group `oas:test`.
- [x] T1 (`ef5fcd5`, agent ad55a402c96175299) RED reader (agent A): `test/uses/detect-loads.test.ts` (R13, refs in Read / Bash / codex exec, search tools and `rg|grep|fd|find|ls|eza` over a cmd or skill root, `detectToolUse` output unchanged), `perf-track.test.ts` (example of R3/R4, share, after, compaction, inline then file read, body size, no result, > 10 min, saved output, foreign ids), `perf-claude.test.ts`, `perf-codex.test.ts` (sub-agent prefix skipped by ordinal), `perf-hermes.test.ts`, `perf-lists.test.ts` (R14), `perf-ledger.test.ts` (R9, R11 with two files that share ids, in both read orders; the same hermes message id in two databases keeps both), `perf-report.test.ts` (R1-R8 with hand-made numbers; a new store with one use does not shorten another store), `perf-collect.test.ts` (payload, peer without perf, broken pass → null, network store not opened, `--since 7d` cuts a 45-day answer). Commit.
- [x] T2 GREEN reader (agent B): `perf-types.ts` (written before T1 by the lead, frozen), `perf-claude.ts`, `perf-codex.ts`, `perf-hermes.ts`, `perf-track.ts`, `perf-lists.ts`, `perf-ledger.ts`, `perf-read.ts` (registry + pass), `perf-report.ts`; small exports in `detect.ts`, `names.ts`, `detect-shell.ts`, `jsonl.ts`, `report.ts`, `readers-db.ts`, `src/usage/claude.ts`, `src/usage/extract-db.ts`. Whole suite + typecheck green. Commit.
- [x] T3 (`b460ba5` in cli-agent-cmd, agent a5e9df77215ded174) RED page (agent C): the four test files of the file structure; browser checks of filters, levels, tints, New counts at the day edge, Cost sums. Commit.
- [x] T4 GREEN page (agent D). Commit.
- [x] T5 Check by an independent counter (agent E, no access to the code of T2): 40 transcripts (20 claude incl. 5 sub-agents, 12 codex, 8 hermes sessions): loads, wait, requests, list sizes. Every difference explained or fixed.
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

## Readings fixed by the RED tests
- Uses per session = counted uses ÷ all sessions [U5]. List lines and chars add up over every sending; list figures per session divide by all threads.
- Tokens and price per load include inline loads; loads, calls, requests and time do not (R5).
- A machine without cost data has no `active` entry. Loose steps are priced with all three terms of R1.
- New counts whole UTC days, the edge day included.

## Amendment A1 (2026-12-31): converge with the second implementation
While this lane was down (gateway 503), another agent was asked to go on and merged its own version: `open-agent-sessions` #90 (`ce26a36`) and `cli-agent-cmd` `22f1f9c`; both are live. Two implementations of one capability → one survivor each.

Live data of that version (page of 2026-12-31T00:19Z, 741 items):
| figure on the page | what the code does | effect |
|---|---|---|
| load time | time from a search call to the load; 0 without a search; the claude, hermes and zcode readers are not covered | typical time is 0 ms for 737 of 741 items |
| all sessions (9,963) | sessions that have a use event | the share of all sessions [U5] is wrong; main4 alone has about 17,700 sessions |
| turns (32,180) | number of use events | list cost is not per request; main4 claude alone has 591,514 requests |
| load tokens | size of the arguments of the tool call | not the text that was loaded |
| list cost of commands | fixed 0 | the claude transcripts hold 16.6k tokens of command lines and 17.5k of other files per session (first real run, main4) |

| capability | impl A (this plan) | impl B (merged) | survivor | retire |
|---|---|---|---|---|
| measure a load (time, calls, tokens) | `src/uses/perf-*.ts` | `DiscoveryTracker`, `estimateToolTokens`, `UseEvent.load*`, ledger columns `load_*` | A | RT1 |
| find a search call | `detectLoads` | `isDiscoveryCall` | A | RT1 |
| price and count per item, all sessions | `perf-report.ts`, `active` | `ItemPerf`, `SkillsSummary`, `sessionCount`, `turnCount`, `descBytes`, `bodyBytes` | A | RT1 |
| page: cost view | `usage_heatmap.cost.js` | `drawPerf` | A | RT2 |
| page: levels, tint, uses per session | css levels h1-h8 with a second hue, tint a/b, measure switch | one-hue h6-h8, `kind-*`, "n (x%)" beside the name | A | RT2 |
| page: created in the last 7 / 14 / 30 days | view New (newest first, by date) | filter Created on every view | both, one state: see below | - |

- RT1: `git merge origin/main`, then remove the code of impl B named above and its tests; keep everything else of that merge (#87-#89, catalog, network checks). `USES_RULES_VERSION` stays `uses-4`: the detection rules are the same and no machine reads its history a third time. The unused ledger columns stay in existing files and are not created in new ones. Check: the whole `bun test` passes and this is empty (`sessionCount` elsewhere belongs to `oas stats`):
  `git grep -nE "DiscoveryTracker|isDiscoveryCall|estimateToolTokens|loadCalls|loadMs|loadTokens|load_(calls|ms|tokens)|ItemPerf|SkillsSummary|sessionCount|turnCount|descBytes|bodyBytes" -- src/uses src/cli test/uses`
- RT2: merge origin/main; the page keeps the file split of this plan; `drawPerf`, `kind-*`, `summary` and their tests go. Hash `view=perf` opens Cost, so links that were sent still work. Check: the tests for the Created filter and `view=perf` pass and this is empty:
  `git grep -nE "drawPerf|kind-(cmd|skill)|totalSessions|totalTurns|loadMs|loadTokens|globalContext" -- cmds/pi/_script/illustrate-kits cmds/pi/_script/illustrate-usage`
- One figure goes away on purpose: the list cost per single skill (description size × number of use events). The page shows the measured list cost per group instead.
- **Created filter stays** [U8]: control `Created: All / 7d / 14d / 30d` in the bar, hash `created=`, works on every view. View New uses the same state: All shows 30 days, a click on 7 / 14 / 30 there sets the filter. The hash key `days` of the RED tests becomes `created` (edit by the RED author, not by the implementer). The tests of impl B for this filter stay.
- Points for T2 / T5 from the first real run: inline loads carry 0.25 calls on average (R5 says 0); 4,592 searches belong to no load; `hermes on bhd-main4` is listed as unread without a failed source.
- An older `oas` on a peer (#90) sends `load*` fields and no `perf`: they are ignored, the machine is named in `missing`.
- Order: finish T2 / T4 → merge main in both branches → RT1 / RT2 → T5 → T6 → T7. The other agent's plan and signoff in `bhd-notes` get one line that points here.

## Results (2026-12-31, lead session 2c4e20a4 after 3aa406f4 stopped on quota)
- Points of A1: (1) a tool step never joins an inline load (RED `aa2ddd3`, `4062691`): 1,611 inline loads on real data, 0 with calls. A `ref` whose item has only an inline load opens a load with route file. (2) 4,524 loose searches: in a sample of 400, 95 % are `grep` / `rg` / `ls` inside longer shell commands, 3,160 have no later load in their session: work on the files, not a search for a load. (3) `unread` names the store count.
- RT1 `5e1306f`, RT2 `d64d28e` + `449b8b6`: both checks are empty. Full `oas` suite: 19-21 failures, main has 22; none in uses or usage. Those absent from the main run are 90 s timeouts at host load 35-46.
- T5, same cut of 40 transcripts, step by step (time, wait, share, calls, size, context, after): claude 179 of 179 equal, codex 159 of 159 equal. List sizes differ by the line break of each line and by how category lines are counted. Loads: compared by @V, 128 of 133 equal. hermes: the counter found that a compaction rewrites rows with new times; fixed (RED `dd8a577`, `1052a5c`): 536 requests and 23 steps, equal in number to the counter without copies; `after` differs on 7 steps, because the counter goes on over a compaction. A compaction of hermes sends its list again (R2).
- A6: 30 / 89 / 176 items for 7 / 14 / 30 days, equal to the count from `addedAt`. A7: 748 of 748 items and 8,599 rows equal to main on the same events.
- First pass on main4: 4 min 14 s and 5 min 25 s, 0.8 GB; next pass 2-5 s.

- @V on work, round 1 (`af23a5abb5a1281be`): "REJECT: 1 blocker. The headline \"List + loads, per use\" is wrong". Uses without measured cost (antigravity, zcode) were in the divisor. Fixed with N5 (sessions without a list are named), N6 (a sub-agent is a session of its own in list figures), N10 (shell text in file names): RED `0a020b5`, `a6db1e5`, then GREEN.

## Signoff
- Plan rev 6 (`0c5f762`): @V `a9005a28c9556cf51`, 2026-12-31T01:29Z: "**APPROVE** plan rev 6 (`0c5f762`), with Amendment A1: **good to build**, no blocking finding."
- Plan rev 4 (`649ecf6`): @V `a9005a28c9556cf51`, 2026-12-30T13:15Z: "**APPROVE** plan rev 4 (`649ecf6`): **good to build**, no blocking finding." Rev 1-3 were rejected (8, 1 and 1 findings, all repaired).
