# OAS stats dashboard (`oas stats` + `oas dash`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development (recommended) or superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Worktree:** `/data/c4t/dev/worktrees/oas-dashboard` · **Branch:** `feat/oas-dashboard` · **Base:** `main`@`5341025`
(Every step: `cd /data/c4t/dev/worktrees/oas-dashboard && git -C . rev-parse --show-toplevel` must print that path. Never run in `/data/c4t/dev/bhd/open-agent-sessions`.)

**Goal:** Add `oas stats` (group / filter any axis vs any stat, all enrolled machines) and `oas dash` (slack-board-look web page over the same aggregator), deployed on main4 and announced in Slack. [U1][U2][U3][U4][U5]

**Architecture:** Each adapter gets an optional `getSessionStats()` returning metadata-only rows (no titles, no text). One pure aggregator (`src/stats/aggregate.ts`) serves the CLI and the dashboard server. Remote hosts are pulled with the multi-machine design's ssh pull (`oas stats --local-only --format json-rows`) and cached; the dashboard aggregates cached raw rows per query and refreshes in the background.

**Tech Stack:** bun + TypeScript (`bun test`, `bun run typecheck`), `bun:sqlite`, `Bun.serve`, one static HTML file with vanilla JS and CSS custom-property tokens copied from slack-board `web/page.html:12`, pm2 + `tailscale serve` on main4.

**Spec:** `flow/plans/2026-12-07-dashboard.design.md` (design, APPROVED 2026-12-07) · Intentions `flow/intentions/2026-12-07-dashboard.md` ([U1]-[U5]) · Depends on `flow/plans/2026-12-07-multi-machine.design.md` (call it D; branch `feat/multi-machine`, worktree `/data/c4t/dev/worktrees/oas-multi-machine`, not merged at plan time).

## Global Constraints
- Quota = caps from `oas.config.yaml` `quota:` vs measured usage; no provider API, no OAuth credentials read. Unset cap shows `No cap set`. [U2]
- Every stat is measured or `null`; `null` renders `n/a`; no seed or demo data anywhere in shipped code. (G1)
- API and cache hold aggregates / metadata only: no `title` key, no transcript text. (G8)
- Dashboard port: loopback `127.0.0.1:8797`; tailnet `tailscale serve --https=18799` (18797 is taken). Read env only in `src/dash/config.ts`. (G10, G12)
- Remote calls always pass `--local-only` (D rule); host cache file mode `0600` in `~/.cache/oas/stats/<host>.json`.
- `oas session list` JSON output is unchanged (stats is a separate command).
- Tests: `bun test <file>`; typecheck `bun run typecheck`; never `bun test` watch; heavy full-suite run via `pueue` group `oas:test` (max 4 cores).
- Per `spb-context` Override 7: T1 is the committed scaffold (final signatures); each later task commits its RED tests first, verified FAIL, then GREEN code. GREEN never edits RED tests.
- UI copy: final strings only from `src/dash/copy.ts` (table in `## UI plan`); zero dev-explanation text.
- Commit trailer on every commit: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus
- Session with 0 messages or missing timestamps -> `duration` is `n/a`, not `0`, not NaN (T2, T3).
- Group with some `null` and some numeric tokens -> number shown with `partial` mark, never silently summed as complete (T3).
- `--group-by` of 3 axes, unknown axis, unknown metric, `--min` non-numeric -> exit code 2 with a one-line error naming the bad token (T7).
- Host offline / hanging / returns non-JSON -> page still answers in < 1 s with a stale chip; other hosts unaffected (T8, T9).
- Same project via symlink path and via git worktree path -> one project row (T2).

## Reuse search (spb-dry §2, §4)
Searched 2026-12-07: terms `getSessionStats SessionStats quota mcp__ tool_use cwd realpath tokens_used input_tokens duration` in `src/` + `test/` on `main`; worktrees < 3 days: `oas-multi-machine` (`feat/multi-machine`, 0 commits ahead of main, no `src/core/hosts.ts` yet); remote branches in 3 days: none relevant.

| Task | Rule/[U#] | Searched | Hit | Decision | Why |
|---|---|---|---|---|---|
| T1 | [U2] per-agent stats | `getSessionStats`, `SessionStats` | none | ADD `src/stats/types.ts`, EXTEND `src/core/types.ts::Adapter` | no stats concept exists |
| T2 | [U2] project axis | `realpath`, `cwd` in adapters | per-adapter cwd reads only | ADD `src/stats/project.ts::resolveProject` | one rule, one function (G5) |
| T2 | [U2] skills/mcp | `mcp__`, `Skill` | only `src/cli/search.ts` text matching | ADD `src/stats/tools.ts::classifyTool` | no classifier exists |
| T4 | [U2] pi skills | `extractSkillReads` | `src/skill-usage/parser.ts::extractSkillReads` | REUSE (call per pi file) | existing pi skill rule |
| T4 | [U2] file fingerprint cache | `computeFingerprint` | `src/skill-usage/cache.ts`, `analyzer.ts` | REUSE `computeFingerprint`; EXTEND cache value type via new `src/stats/rowcache.ts` | cache holds SkillMatch only; stats rows differ |
| T4,T5 | adapters | `resolvePath collectJsonlFiles safeStat` | `src/adapters/fs-utils.ts` | REUSE | path helpers exist |
| T7 | [U3] host name, pull, cache | `hosts`, `pullHost`, `host_name` | D design only (`feat/multi-machine` has no code) | REUSE D `src/core/hosts.ts` in T8; T7 uses a local resolver until D lands | avoid a parallel ssh copy |
| T9 | [U1] server look | slack-board `web/page.html:12` tokens, `ops/deploy/deploy.sh` | exists in other repo | COPY tokens (different language, cannot import) | design Q "similarity" |

## DoD (binary, user-observable)
- [ ] D1 `oas stats --group-by agent --metric sessions,tokens --format json` on main4 prints rows with real numbers; `n/a` / `null` only where the agent stores no such field. [U2]
- [ ] D2 `--group-by project`, `--group-by model`, `--group-by host` each change the grouping keys. [U2][U3][U4]
- [ ] D3 `--where agent=claude --min tokens=1000` removes non-matching groups; `--group-by agent,model` yields 2-axis groups. [U4]
- [ ] D4 `stats` lists main4 AND main2 hosts by default; `--local-only` lists only the local host. [U3]
- [ ] D5 `https://bhd-main4.raven-tuatara.ts.net:18799/` opens in abw with host chips `main4` and `main2` and real numbers; `curl .../healthz` sha == `git rev-parse --short HEAD` of main. [U1][U2][U3]
- [ ] D6 In the page: axis picker, stat picker and filter chips each change the table; removing a chip restores rows. [U4]
- [ ] D7 Page numbers for `group by agent` equal `oas stats --group-by agent --format json` for the same query. [U2]
- [ ] D8 `curl .../api/stats?groupBy=agent` response contains no `title` key and no text of any session. (G8)
- [ ] D9 Temporary bad host in config -> chip shows `offline · cached <age> ago`, page loads in < 1 s. [U3] (G7)
- [ ] D10 Quota: cap set in config -> meter shows used/cap; cap unset -> tile `No cap set`. [U2]
- [ ] D11 Claude (`~/.claude`, `~/.claude-clipwx`) rows appear in `oas stats` on main4; `pi:omo` path resolved or entry removed; per-agent row counts print to stderr. (G13) [U2][U3]
- [ ] D12 UI: screenshots dark + light at 1280 px and 390 px for the first screen, and for empty, error, stale-host, no-cap states; 0 console/page errors; copy guard test PASS; no horizontal page scroll at 390 px. [U1]
- [ ] D13 Verifier PASS on code, merge to `main`, deploy, post-deploy live check done, Slack progress posted in thread `1796628108.817049`. [U6] ("implement them completely and also deployed and post progress")
- [ ] D14 Old mockup stopped: `pm2 describe oas-dash-illustrate` fails; `_STATE.md` lists the new pm2 + serve entry. [U5]

## User stories
- S1 As the owner, I open one page and see usage per project, CLI agent, and model, so I know where my agent time goes. [U2]
- S2 As the owner, I pick any axis and any stat (sessions, tokens, duration, tools, MCP, skills), so I compare them. [U2][U4]
- S3 As the owner, I filter by an axis value or a minimum stat value, so I isolate one agent or heavy projects. [U4]
- S4 As the owner, I see main2 and main4 in one view and filter by host, so I need not open each machine. [U3]
- S5 As the owner, I see a quota meter against a cap I set, so I notice when I approach it. [U2]
- S6 As the owner, I run the same queries in `oas stats` from a terminal and get the same numbers. [U2][U4]
- S7 As the owner, the page looks and behaves like the slack-board app (same tokens, chips, dark/light), so I need not learn a new tool. [U1]
- S8 As the owner, an offline machine shows as cached with its age instead of breaking the page. [U3]
- S9 As the owner, the CLI work is what ships (not only a mockup), so the dashboard stays live on main4. [U5]

## Cases (worst first; each maps to a DoD check)
| # | Case | Expected | DoD |
|---|---|---|---|
| C1 | Fake/demo numbers shown (mockup had simulated fields) | none; zero sessions -> empty state, no numbers (G1) | D12 |
| C2 | Host offline / ssh hangs / bad JSON | stale chip + cached rows, page < 1 s, other hosts live (G5,G7) | D9 |
| C3 | Agent stores no tokens (hermes zero rows, zcode none) summed as 0 | `n/a`; mixed -> `partial` mark (G2) | D1 |
| C4 | Title/transcript leaks through API or cache | schema has no title; cache 0600 (G8) | D8 |
| C5 | 3-day idle session inflates duration | active time, gaps capped at 30 min (G3) | D1 |
| C6 | Same project under symlink or worktree path | one project row (G5) | D2 |
| C7 | MCP tool named differently per agent | only `mcp__<server>__<tool>`; others plain tools (G4) | D1 |
| C8 | Every UI query rescans 9 GB stores | cached snapshot; 2 queries -> 1 scan (G6) | D5,D7 |
| C9 | Port 18797 taken; pm2 dies | deploy script checks free port; healthz sha + refresh ts (G10,G11) | D5 |
| C10 | Quota cap with unknown metric | config load error naming the metric (G9) | D10 |
| C11 | Claude/pi:omo rows missing on a box | stderr per-agent row counts (G13) | D11 |
| C12 | Bad CLI input (3 axes, unknown metric, `--min tokens=abc`) | exit 2, one-line error | D3 |
| C13 | Filter matches nothing | `No sessions match these filters` | D12 |
| C14 | Narrow viewport / keyboard-only / light theme | no h-scroll at 390 px, focus ring, AA contrast | D12 |
| C15 | `oas session list --format json` consumers | output unchanged | D1 |
| C16 | `host` axis before D merged | T8 blocked on D; T1-T7, T9-T12 build local-only but T13 does not run until T8 is done | D4 |

## UI plan
Rules: `~/.pi/agent/prompts/_references/spb/ui-plan.md`. Look source: slack-board `/data/c4t/dev/bhd/slack-board/web/page.html` (`[data-style="linear"]` tokens + light via `prefers-color-scheme`). Mockup layout source: `/tmp/oas-dash-illustrate/template.html`.

**Main focus:** the pivot table + bar list answering "which `<axis>` consumed which `<stat>`" (first screen: group by agent, stats sessions + tokens, all time, all hosts). [U2][U4]

| # | Component | Role | Placement | WHY here | Best practice | Page-structure link |
|---|---|---|---|---|---|---|
| 1 | Pivot table + inline bars | MAIN | centre | the answer; bar + number side by side so size and value read together | number beside every bar (no colour-only), sticky header, sortable columns | existing (slack-board board column) |
| 2 | Axis picker (native `select`, 1-2 axes) | secondary | left rail | changes the question; used every visit | native controls = free keyboard + a11y | existing rail |
| 3 | Stat picker (checkbox group) | secondary | left rail under axis | same decision tier as axis | native checkboxes | existing rail |
| 4 | Filter chips | secondary | top bar | chips = current state, one click removes (slack-board chip pattern) | visible state + remove control, 24 px targets | existing top bar |
| 5 | Host chips (live / stale / offline) | contextual | top bar right | trust signal for every number | status text, not colour only | existing sync indicator |
| 6 | Quota tiles / meters | secondary | above table | answers "quota" without leaving the page | meter with text `used / cap`; unset = text tile | new, same card style |
| 8 | Error banner | rare | top of centre | failure must be visible, not hidden | `role="alert"` | existing banner |

**Copy (final; text here = text that ships, all from `src/dash/copy.ts`):**
| Where | Final text | End-user meaning |
|---|---|---|
| Page title / h1 | `OAS usage` | what this page is |
| Host chip live | `main2 · 12 min ago` | last refresh age |
| Host chip stale | `main2 · offline · cached 3 h ago` | data is old |
| Empty table | `No sessions match these filters` | filters too narrow |
| Unknown cell | `n/a` (tooltip `This agent does not store tokens`; tooltip text uses the stat name) | agent lacks the stat |
| Partial cell mark | `~` after number (tooltip `Some sessions do not report this`) | number is a lower bound |
| Quota tile unset | `No cap set` | no cap to compare |
| Quota meter | `1.2M / 5M tokens this week` | used vs cap |
| Error banner | `Could not load stats` + button `Try again` | load failed |
| Axis labels | `Project`, `Agent`, `Model`, `Host` | grouping choices |
| Stat labels | `Sessions`, `Messages`, `Tokens`, `Active time`, `Tool calls`, `MCP calls`, `Skill calls` | stats |

**States per component:** loading (skeleton rows), empty, error banner, host stale/offline, quota unset, agent without field (`n/a`), partial (`~`). **A11y:** keyboard-operable pickers and chips, visible focus ring (`:focus-visible` from tokens), contrast >= 4.5:1 in both themes, targets >= 24 px, tables with `<th scope>`, `aria-live="polite"` on result count. **Viewports:** 1280 px and 390 px (16 px gutter, no horizontal page scroll; table scrolls inside its own container).

**Dev-copy guard Task:** T10. **UI DoD rows:** D5, D6, D9, D10, D12.

## Lanes and seams (parallel shape, `_split-scaffold-work-yield.md`)
- Scaffold: T1 (final signatures; committed first). Shared pure core: T2, T3 (one lane, small).
- Lane A (extractors): T4 (JSONL), T5 (SQLite). Files `src/stats/extract/*`, `src/adapters/*`, `src/stats/rowcache.ts`. Touches no file of lane B or C.
- Lane B (quota): T6. Files `src/stats/quota.ts`, `src/config/*`.
- Lane C (UI): T10, T11. Files `src/dash/copy.ts`, `src/dash/page.html`; built against the T1 contract and fake rows.
- Seam T7 (A+B+core -> collector + CLI); seam T8 (T7 + D -> remote hosts); seam T9 (T7+T8+T6 -> server; T10 copy consumed by T9 via `HostView`); seam T11 (T9 + T10 -> page); T12 deploy artifacts.
- Final integrator: T13 (gates, merge, deploy, live proof, Slack). Each lane item: RED tests locked, then GREEN (Override 7).

## File structure
- New: `src/stats/{types,project,tools,duration,aggregate,quota,collect,rowcache,hosts}.ts`, `src/stats/extract/{claude,pi,grok,codex,hermes,zcode,opencode}.ts`, `src/cli/stats.ts`, `src/dash/{config,copy,server,page.html}`, `ops/deploy/{oas-dash.sh,ecosystem.oas-dash.cjs}`, tests `test/stats-*.test.ts`, `test/dash-*.test.ts`.
- Edit: `src/core/types.ts`, `src/adapters/{claude,pi,grok,codex,hermes,zcode,opencode}.ts` (delegate to `src/stats/extract/*`; adapters stay thin), `src/config/{types,validate}.ts`, `bin/oas`, `oas.config.yaml`, `README.md`, `_STATE.md`.

---

### Task 1: Contract scaffold (types, Adapter hook, stubs)
Cites: [U2][U4]. Reuse: ADD types; EXTEND `src/core/types.ts::Adapter`.

**Files:**
- Create: `src/stats/types.ts`, stubs (throw `not implemented`) `src/stats/{project,tools,duration,aggregate,quota,collect,hosts,rowcache}.ts`, `src/stats/extract/*.ts`, `src/cli/stats.ts`, `src/dash/{config,copy,server}.ts`
- Modify: `src/core/types.ts:110` (`Adapter`), `src/config/types.ts:30` (`Config.quota?`)
- Test: `test/stats-contract.test.ts`

**Interfaces (Produces, FINAL):**
```ts
export type Axis = "project" | "agent" | "model" | "host";
export type Metric = "sessions" | "messages" | "tokens" | "duration" | "tools" | "mcp" | "skills";
export interface TokenCounts { total: number | null; in: number | null; out: number | null; cacheRead: number | null; cacheWrite: number | null }
export interface SessionStats {
  id: string; host: string; agent: AgentKind; alias: string;
  project: string | null; model: string | null;
  started: string | null; ended: string | null;       // ISO
  messages: number | null; activeMs: number | null;
  tokens: TokenCounts | null;
  tools: Record<string, number> | null;                // plain + mcp tool names -> calls
  mcp: Record<string, number> | null;                  // server -> calls
  skills: Record<string, number> | null;               // skill -> calls
}
export type AdapterSessionStats = Omit<SessionStats, "host">;
export interface StatsQuery { groupBy: Axis[]; metrics: Metric[]; where: Partial<Record<Axis, string[]>>; min: Partial<Record<Metric, number>> }
export interface Cell { value: number | null; partial: boolean }
export interface StatsGroup { key: Partial<Record<Axis, string>>; cells: Record<Metric, Cell> }
export interface StatsResult { query: StatsQuery; groups: StatsGroup[]; totals: Record<Metric, Cell>; sessionCount: number }
export interface QuotaCap { agent?: string; model?: string; metric: Metric; per: "day" | "week" | "month"; limit: number }
```
`Adapter.getSessionStats?(): AdapterSessionStats[]` (optional; absent = agent has no stats).

- [ ] **Step 1: RED** `test/stats-contract.test.ts`: `import type` of every name above compiles; `createClaudeAdapter(...).getSessionStats` is `undefined` today. Run `bun run typecheck` -> FAIL (modules missing).
- [ ] **Step 2:** Write `src/stats/types.ts` exactly as above; add the `Adapter` hook and `Config.quota?: QuotaCap[]`; create each stub exporting its final signature (listed per task) and throwing `new Error("not implemented")`.
- [ ] **Step 3:** `bun run typecheck` -> exit 0; `bun test test/stats-contract.test.ts` -> PASS.
- [ ] **Step 4: Commit** `git add src test && git commit -m "feat(stats): contract scaffold for oas stats + dash"`.

### Task 2: Pure helpers (project, duration, tool classifier)
Cites: [U2] "project / cli agent / model", "duration", "skills + tools + mcp use". Reuse: ADD (§4). Gotchas G3, G4, G5.

**Files:** `src/stats/{project,duration,tools}.ts`; Test: `test/stats-helpers.test.ts`.

**Interfaces (Produces):**
- `resolveProject(cwd: string | null | undefined): string | null` — realpath (fallback input), then if inside a git worktree use `basename` of the dir that holds `--git-common-dir`; else basename of the path; `null` for empty. Per-run memo `Map<realpath(cwd), string|null>`: one `git rev-parse` spawn per distinct cwd, not per session.
- `activeDurationMs(timestamps: string[], capMs?: number): number | null` — sorted gaps, each capped at `capMs` (default `1_800_000`); `null` when < 2 valid timestamps.
- `classifyTool(name: string): { kind: "mcp"; server: string; tool: string } | { kind: "tool"; name: string }` — mcp only for `^mcp__([^_]+(?:_[^_]+)*)__(.+)$`-style `mcp__<server>__<tool>`; everything else `tool`.

- [ ] **Step 1: RED tests** (assert exactly):
  - `activeDurationMs(["2026-12-01T00:00:00Z","2026-12-04T00:00:00Z"]) === 1_800_000` (G3); `activeDurationMs([])` and one timestamp -> `null`; invalid strings ignored.
  - `classifyTool("mcp__slack__post_message")` -> `{kind:"mcp",server:"slack",tool:"post_message"}`; `classifyTool("Bash")` -> `{kind:"tool",name:"Bash"}`; `classifyTool("mcp__")` -> `tool` (never guessed). (G4)
  - `resolveProject`: temp dir `real/x` and symlink `link -> real/x` give equal results; a `git worktree add` of repo `repo1` at `wt/repo1-feat` resolves to `repo1`; `resolveProject("")` -> `null`; 2 calls with the same cwd spawn `git` once (inject a spawn counter). (G5)
- [ ] **Step 2:** Run `bun test test/stats-helpers.test.ts` -> FAIL ("not implemented"). Commit RED.
- [ ] **Step 3:** Implement the three functions; use `node:fs.realpathSync` and `git rev-parse --git-common-dir` via `Bun.spawnSync` with 2 s timeout.
- [ ] **Step 4:** Tests PASS; `bun run typecheck`; commit `feat(stats): project, duration, tool helpers`.

### Task 3: Aggregator (group, filter, min, null/partial)
Cites: [U4] "filter / grouping on: axsis vs any of the stats". Reuse: ADD `src/stats/aggregate.ts`. Gotcha G2.

**Files:** `src/stats/aggregate.ts`; Test: `test/stats-aggregate.test.ts`.

**Interfaces (Produces):**
- `aggregateStats(rows: SessionStats[], query: StatsQuery): StatsResult`
- `parseStatsArgs(opts: Record<string, string | number | boolean>): StatsQuery` — throws `StatsArgError` (message names the bad token) for: >2 axes, unknown axis/metric, `--min` not numeric.
- Metric rules: `sessions` count; `messages` sum; `tokens` sum of `tokens.total ?? in+out` (null if all absent); `duration` sum of `activeMs`; `tools` sum of all `tools` values; `mcp` sum of `mcp`; `skills` sum of `skills`. Group cell: all rows null -> `{value:null,partial:false}`; some null -> `{value:sum,partial:true}`. `where` exact match on any listed axis; `min` keeps groups with `value >= N` (null never passes).

- [ ] **Step 1: RED tests:** (a) rows `[{agent:claude,tokens:100},{agent:claude,tokens:null},{agent:pi,tokens:50}]` group by agent -> claude `{value:100,partial:true}`, pi `{value:50,partial:false}` (G2); (b) all-null group -> `value:null`; (c) `where:{agent:["claude"]}` drops pi; (d) `min:{tokens:60}` drops pi, keeps claude; (e) 2-axis `agent,model` produces cross groups; (f) `parseStatsArgs({"group-by":"a,b,c"})` throws with message containing `a,b,c`; `{metric:"nope"}` message contains `nope`; `{min:"tokens=abc"}` throws; (g) empty rows -> `groups:[]`, `sessionCount:0`.
- [ ] **Step 2:** run -> FAIL; commit RED.
- [ ] **Step 3:** Implement. Single pass reduce into `Map<string, acc>`; sort groups by first requested metric desc, nulls last.
- [ ] **Step 4:** PASS + typecheck; commit `feat(stats): aggregator with group/filter/min`.

### Task 4: JSONL extractors (claude, pi, grok)
Cites: [U2] model/tokens/tools/mcp/skills per agent (design table [E3]). Reuse: REUSE `fs-utils::collectJsonlFiles,resolvePath`, `skill-usage/parser::extractSkillReads` (pi skills), `skill-usage/cache::computeFingerprint`; ADD `src/stats/rowcache.ts`. Gotchas G4, G6, A2.

**Files:** `src/stats/extract/{claude,pi,grok}.ts`, `src/stats/rowcache.ts`; EXTEND `src/adapters/{claude,pi,grok}.ts` (add `getSessionStats` delegating to extractors); Test: `test/stats-extract-jsonl.test.ts` with fixtures `test/fixtures/stats/{claude,pi,grok}/*.jsonl` (small, hand-written, no real content).

**Interfaces (Produces):**
- `extractClaudeStats(filePath: string, entry: OtherAgentEntry): AdapterSessionStats` — `project` = `resolveProject(first record cwd)`; `model` = last `message.model`; tokens = sum `message.usage` (`input_tokens`,`output_tokens`,`cache_read_input_tokens`,`cache_creation_input_tokens`; `total = in+out`); `tools` from `tool_use` names; `mcp` via `classifyTool`; `skills` from `Skill` tool_use `input.skill`; `activeMs` via `activeDurationMs`.
- `extractPiStats(filePath, entry)` — header `cwd`; model from `model_change.modelId` else `message.model`; tokens from `usage.input/output/totalTokens`; tools = `toolCall` names; skills = count of `extractSkillReads(filePath)` by skill.
- `extractGrokStats(dir, entry)` — `summary.json info.cwd`; model/tokens from `chat_history.jsonl` when present else `null` (A2: if absent, record in task notes and keep `null`).
- `createRowCache(cacheDir: string): { get(fp: string): AdapterSessionStats | undefined; set(fp: string, row: AdapterSessionStats): void; flush(): Promise<void> }` keyed by `computeFingerprint(path,size,mtimeNs,parserVersion)`; file `0600`.

- [ ] **Step 1: RED tests:** claude fixture with 2 assistant records (model `claude-opus-4`, usage in 10/out 5 and 20/5), tool_use `Bash`, `mcp__slack__post_message`, `Skill{skill:"deploy"}`, cwd symlink -> expect `tokens.in=30,out=10,total=40`, `tools={Bash:1,"mcp__slack__post_message":1,Skill:1}`, `mcp={slack:1}`, `skills={deploy:1}`, `model="claude-opus-4"`; pi fixture with `model_change`, `toolCall read SKILL.md` -> `skills={x:1}`; grok fixture without usage -> `tokens:null`; none of the rows contains a `title` key; second `getSessionStats()` call on unchanged files makes 0 parser calls (spy on extractor) (G6).
- [ ] **Step 2:** run -> FAIL; commit RED.
- [ ] **Step 3:** Implement extractors streaming line by line via `splitJsonlLines`; bad line skipped (count in a `warnings` stderr line, never throws).
- [ ] **Step 4:** PASS + typecheck; also run `bun test test/claude-adapter.test.ts` (no regression); commit `feat(stats): claude/pi/grok session stats`.

### Task 5: SQLite extractors (codex, hermes, zcode, opencode)
Cites: [U2] same. Reuse: REUSE adapter path resolution already in each adapter; ADD `src/stats/extract/{codex,hermes,zcode,opencode}.ts`. Gotchas G2 (hermes zero rows), A1 (codex rollout cost).

**Files:** the four extractors; EXTEND the four adapters with `getSessionStats`; Test: `test/stats-extract-sqlite.test.ts` building tiny temp DBs with the real column names from design [E3].

**Interfaces (Produces):** each `extractXStats(dbPath: string, entry: AgentEntry): AdapterSessionStats[]`:
- codex: `threads(cwd, model, tokens_used, created_at, updated_at, rollout_path)` -> `tokens={total:tokens_used,...null}`; tools/mcp/skills from the rollout JSONL only if `rolloutTools: true` (default `false` until the T5 benchmark in Step 5 shows < 5 s per 1000 threads; else `null`) (A1).
- hermes: `sessions(cwd, model, input_tokens, output_tokens, tool_call_count, tool_names, ...)`; token rows with both 0 AND `tool_call_count>0` -> `tokens:null` (recent rows are 0 = not recorded, G2).
- zcode: `session(directory)`, `message.data.model.modelID`, `tool_usage` table counts; tokens `null`.
- opencode: `session(directory, model)`, `tokens_input/output/reasoning/cache_*`, `part` rows for tools.
- Open DBs read-only (`new Database(path,{readonly:true})`), always `close()`.

- [ ] **Step 1: RED tests** per agent: temp DB fixture -> exact `SessionStats` fields (project via `resolveProject`, model, tokens, tools); hermes zero-token row -> `tokens === null`; zcode `tokens === null`; locked/missing DB -> returns `[]` and one stderr line (no throw); DB opened `readonly` (assert write attempt throws).
- [ ] **Step 2:** run -> FAIL; commit RED.
- [ ] **Step 3:** Implement the four extractors.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5:** Benchmark: `OAS_STATS_BENCH=1 bun test test/stats-extract-sqlite.test.ts -t bench` against real `~/.codex/state_5.sqlite` rollouts; record the number in `flow/plans/2026-12-07-dashboard.proof.md`; set `rolloutTools` default by the rule above.
- [ ] **Step 6: Commit** `feat(stats): codex/hermes/zcode/opencode session stats`.

### Task 6: Quota config + evaluator
Cites: [U2] "quota". Reuse: EXTEND `src/config/validate.ts::validateConfig`; ADD `src/stats/quota.ts`. Gotcha G9.

**Files:** `src/config/{types,validate}.ts`, `src/stats/quota.ts`; Test: `test/stats-quota.test.ts`.

**Interfaces (Produces):**
- `oas.config.yaml`: `quota: [{ agent?: string, model?: string, metric: Metric, per: day|week|month, limit: number }]`.
- `validateConfig` throws `quota[<i>].metric "<x>" is not a known stat` for unknown metric; `limit` must be > 0.
- `evaluateQuota(rows: SessionStats[], caps: QuotaCap[], now: Date): QuotaStatus[]` with `QuotaStatus = { cap: QuotaCap; used: number | null; ratio: number | null; windowStart: string }`; no caps -> `[]`.

- [ ] **Step 1: RED tests:** unknown metric -> config error naming `"fuel"`; `limit: 0` rejected; tokens cap 1000/week with rows 600 (this week) + 700 (last month) -> `used=600, ratio=0.6`; cap on `agent: claude` ignores pi rows; all-null tokens -> `used:null`.
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** implement. **Step 4:** PASS + typecheck; commit `feat(stats): quota caps from config`.

### Task 7: Collector, snapshot cache, `oas stats` CLI, config coverage
Cites: [U2][U4] CLI; [U2][U3] (project and agent axes need every agent on every enrolled machine to report rows, so per-agent row counts print to stderr). Reuse: REUSE `core/registry::createRegistry`; EXTEND `bin/oas` command switch (~`bin/oas:991-1106`) and `parseArgs` (`bin/oas:350`); ADD `src/stats/collect.ts`, `src/cli/stats.ts`. Gotchas G6, G8, G13.

**Files:** `src/stats/collect.ts`, `src/cli/stats.ts`, `bin/oas`, `oas.config.yaml`; Tests: `test/stats-collect.test.ts`, `test/cli-stats.test.ts`.

**Interfaces (Produces):**
- `resolveHostName(config: { host_name?: string }): string` (`config.host_name ?? os.hostname().split(".")[0]`; T8 replaces with D's resolver if D exports one).
- `collectLocalStats(registry: AdapterRegistry, host: string): { rows: SessionStats[]; coverage: Record<string, number> }` — `coverage` key `<agent>:<alias>`; adapter without `getSessionStats` -> coverage `0`; adapter error -> stderr line naming `<agent>:<alias>`, run continues.
- `writeSnapshot(host: string, rows: SessionStats[], dir?: string): void` / `readSnapshot(host: string, dir?: string): { rows: SessionStats[]; savedAt: string } | null` at `~/.cache/oas/stats/<host>.json`, mode `0600`.
- `runStats(argv: Record<string,string|number|boolean>, io?: { out(s: string): void; err(s: string): void }): Promise<number>` — flags `--group-by --metric --where --min --format json|text|rows --local-only`; `--format rows` prints raw `SessionStats[]` (used by remote pulls, T8); exit 2 on `StatsArgError`; prints per-agent row counts to stderr (G13).
- `bin/oas`: `oas stats ...` -> `runStats`; help text lists the flags.
- `oas.config.yaml`: add `claude` entries (`path: ~/.claude` alias `main`; `path: ~/.claude-clipwx` alias `clipwx`) and repair or remove `pi:omo` (`path: ../vendor-omo/...` does not exist: check `ls`; remove entry if still missing).

- [ ] **Step 1: RED tests:** `collectLocalStats` with 2 fake adapters (one without the hook) -> coverage `{ "claude:main": 3, "grok:grok": 0 }`, adapter throwing -> others still returned; snapshot file mode `0o600` and JSON has no `title` key (G8); `runStats` with `{ "group-by": "agent", metric: "sessions", format: "json" }` returns exit 0 and JSON `groups[].key.agent`; `{ "group-by": "a,b,c" }` -> exit 2 and stderr contains `a,b,c` (C12); stdout JSON parses even when adapters print warnings (warnings only on stderr); `oas session list --format json` fixture output unchanged (C15).
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** implement collector, snapshot, CLI, wiring, config edits.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5:** Live: `cd /data/c4t/dev/worktrees/oas-dashboard && bun install --frozen-lockfile && bun bin/oas stats --group-by agent --metric sessions,tokens --format text --local-only` -> prints rows for claude and at least 1 other agent; record output in `flow/plans/2026-12-07-dashboard.proof.md` (DoD D1, D11).
- [ ] **Step 6: Commit** `feat(stats): oas stats CLI, collector, snapshot cache, claude coverage`.

### Task 8: Multi-machine enrollment (BLOCKING PREREQUISITE for T13: D merged to `main`)
Cites: [U3] "enroll across machine stats ... (like currently: main2 main4)". Reuse: REUSE D `src/core/hosts.ts` pull + cache + timeout + quoting (name per D plan; design names it `pullHost`/`pullHostSessions`), ADD `src/stats/hosts.ts`. Gotchas G7, G1 (recursion).

**Precondition step:** `git -C /data/c4t/dev/worktrees/oas-dashboard fetch origin && git merge-base --is-ancestor <D merge sha> main`. D not merged -> STOP this task and report blocked on D (C16). [U3] has no user deferral: T1-T7, T9-T12 may be built and tested local-only meanwhile, but T13 (merge, deploy) does not start until T8 is done and D4/D5/D9 pass.

**Files:** `src/stats/hosts.ts`; Test: `test/stats-hosts.test.ts` with a fake `ssh` executable on PATH (D test pattern).

**Interfaces (Produces):**
- `collectAllStats(config: Config, registry: AdapterRegistry, opts: { localOnly?: boolean }): Promise<{ rows: SessionStats[]; hosts: HostState[]; coverage: Record<string, Record<string, number>> }>`
- `HostState = { name: string; state: "live" | "stale" | "offline"; savedAt: string | null; error?: string }`
- Remote call = D pull of `<oas> stats --local-only --format rows`; success -> `writeSnapshot`; failure/timeout/invalid JSON -> `readSnapshot` rows with `state:"stale"` (or `offline` and no rows if no snapshot) plus stderr line naming the host (G5, G7).
- `runStats` default = `collectAllStats` unless `--local-only`; `host` axis becomes meaningful.

- [ ] **Step 1: RED tests:** fake ssh returns rows JSON for main2 -> result contains `host:"main2"` and local host rows; fake ssh argv contains `--local-only` (G1); hanging ssh stub (sleep 30) with `timeout_s: 1` -> returns < 3 s with local rows + stale cache; non-JSON stdout -> host `state:"stale"`, exit 0, local rows intact; quoted argv with `'; touch /tmp/x #` creates no file.
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** implement. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** add `hosts:` main2 entry to `oas.config.yaml` per D design deploy step 4; commit `feat(stats): enroll remote hosts in stats`.

### Task 9: Dashboard server + config accessor
Cites: [U1] same stack as slack-board (server + `/healthz`), [U3]. Reuse: REUSE `collectAllStats`/`aggregateStats`/`evaluateQuota`/`parseStatsArgs`; ADD `src/dash/{config,server}.ts`. Gotchas G6, G7, G8, G11, G12.

**Files:** `src/dash/{config,server}.ts`, `bin/oas` (`dash serve`); Test: `test/dash-server.test.ts`, `test/dash-config.test.ts`.

**Interfaces (Produces):**
- `getDashConfig(): { port: number; host: string }` — the ONLY reader of `OAS_DASH_PORT` / `OAS_DASH_HOST` (defaults `8797`, `127.0.0.1`).
- `startDash(opts: { port: number; host: string; loadRows: () => Promise<CollectResult>; refreshMs?: number; sha: string; now?: () => Date }): { stop(): void; port: number }`.
- Routes: `GET /` -> `page.html`; `GET /api/stats?groupBy=&metric=&where=&min=` -> `{ result: StatsResult, hosts: HostView[], quota: QuotaView[], generatedAt }`; `GET /healthz` -> `{ sha, refreshedAt, ok }`.
- `HostView = { name; state; chip: string }`, display strings produced by `src/dash/copy.ts` (T10) so the page only renders.
- Refresh: one in-flight refresh at a time, every `refreshMs` (default 300_000); requests aggregate over the last cached rows (never scan on request). Bad query -> 400 `{error}` naming the bad token.

- [ ] **Step 1: RED tests:** 2 sequential `/api/stats` calls -> `loadRows` called once (G6); `loadRows` that never resolves -> `/api/stats` answers < 1 s from the previous snapshot (G7); response JSON contains no `title` key (recursive key scan) (G8); `/healthz` returns the injected sha (G11); `?groupBy=a,b,c` -> 400; grep test: `process.env.OAS_DASH` appears in `src/dash/config.ts` only (G12).
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** implement on `Bun.serve`; wire `bin/oas dash serve --port --host`. **Step 4:** PASS + typecheck; commit `feat(dash): stats server with background refresh`.

### Task 10: Dev-copy guard + copy module (RED first)
Cites: [U1] production-ready, no dev explanation (spb Override 13). Reuse: ADD `src/dash/copy.ts`, `test/dash-copy-guard.test.ts`.

**Files:** `src/dash/copy.ts`, `test/dash-copy-guard.test.ts`.

**Interfaces (Produces):** `src/dash/copy.ts` exports every string in the UI-plan copy table plus `hostChip(state: HostState, now: Date): string`, `cellText(cell: Cell, metric: Metric): { text: string; hint?: string }`, `quotaText(status: QuotaStatus): string`.

- [ ] **Step 1: RED tests:** (a) guard: `src/dash/page.html` and `src/dash/copy.ts` do not match `/simulated|TODO|mock|placeholder|coming soon|beta|debug|\bR[1-5]\b|read-only|localStorage|Tip:|How to use|oas\.config|\.yaml|\.yml|config file|env var/i`; (b) `hostChip({name:"main2",state:"live"},12 min ago)` === `main2 · 12 min ago`; stale 3 h -> `main2 · offline · cached 3 h ago`; (c) `cellText({value:null,partial:false},"tokens")` -> `{text:"n/a",hint:"This agent does not store tokens"}`; partial -> text ends with `~`; (d) `quotaText` unset -> `No cap set`.
- [ ] **Step 2:** run -> guard (a) FAILS today because `page.html` is absent (file-exists assertion) and (b)-(d) FAIL "not implemented"; commit RED.
- [ ] **Step 3:** implement `copy.ts`. **Step 4:** (b)-(d) PASS; (a) goes green in T11. Commit `feat(dash): final UI copy module`.

### Task 11: Dashboard page
Cites: [U1] "similarity to <#C0CQMF7UH16>", [U2][U4][U5]. Reuse: COPY tokens from slack-board `web/page.html:12`; start layout from `/tmp/oas-dash-illustrate/template.html` and delete every simulated field and badge; no new framework.

**Files:** `src/dash/page.html`; Test: `test/dash-page.test.ts`; proof `flow/plans/2026-12-07-dashboard.proof.md`.

**Interfaces:** page calls `GET /api/stats` with the same params as the CLI; renders only server-provided strings (`chip`, cell `text`/`hint`); copy from the UI-plan table.

- [ ] **Step 1: RED test** `test/dash-page.test.ts` using the T9 server with fake `loadRows`: `GET /` returns HTML containing `<title>OAS usage</title>`, `data-style="linear"`, `prefers-color-scheme`, labelled controls (`<label for=` for axis), `role="alert"` slot, `aria-live="polite"`; no `<script src=` pointing outside the origin; T10 guard (a) now passes.
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** write `page.html`: top bar (h1, host chips, filter chips), left rail (axis select, stat checkboxes), centre (quota tiles, table with inline bars, empty / loading skeleton / error banner); 16 px gutters; table in `overflow-x:auto` container.
- [ ] **Step 4:** PASS + typecheck + `bun test test/dash-*.test.ts`.
- [ ] **Step 5 (UI proof, DoD D12):** run `bun bin/oas dash serve --port 8797` in background (`pueue`-free, short-lived), open with `abw`, capture dark + light at 1280 and 390 px for: first screen, empty (`?where=agent=none`), error (stop server mid-load), stale host (fake host in config), no-cap tile; assert 0 console errors; save under `flow/plans/proof/dashboard/`; verify `document.documentElement.scrollWidth <= innerWidth` at 390 px.
- [ ] **Step 6: Commit** `feat(dash): usage dashboard page`.

### Task 12: Deploy artifacts + docs
Cites: [U6] "deployed". Reuse: pattern of slack-board `ops/deploy/deploy.sh` (healthz sha check); ADD `ops/deploy/{oas-dash.sh,ecosystem.oas-dash.cjs}`. Gotchas G10, G11.

**Files:** `ops/deploy/oas-dash.sh`, `ops/deploy/ecosystem.oas-dash.cjs`, `README.md` (stats + dash usage), `_STATE.md` (entry), Test: `test/dash-deploy-script.test.ts`.

**Interfaces:** `oas-dash.sh [--dry-run]`: (1) fail if `8797` or `18799` is bound by another process (`ss -ltnp`); (2) `pm2 startOrReload ops/deploy/ecosystem.oas-dash.cjs` (name `oas-dash`, cwd repo, `bun bin/oas dash serve --port 8797`, env `OAS_DASH_PORT`); `pm2 save`; (3) `tailscale serve --bg --https=18799 http://127.0.0.1:8797`; (4) poll `/healthz` until `sha == git rev-parse --short HEAD` (60 s); (5) print the tailnet URL.

- [ ] **Step 1: RED:** test runs `oas-dash.sh --dry-run` with a fake `ss` reporting 8797 taken -> exit non-zero naming port `8797`; with free ports -> prints the 4 planned commands and exits 0.
- [ ] **Step 2:** FAIL; commit RED. **Step 3:** implement script + ecosystem file; README sections (usage of `oas stats` flags, `oas dash serve`, `quota:` example, `hosts:` pointer to D docs).
- [ ] **Step 4:** PASS; commit `feat(dash): pm2 + tailscale deploy script and docs`.

### Task 13: Gates, merge, deploy, live proof, Slack
Cites: [U6] "implement them completely and also deployed and post progress into that slack channel"; [U7]; [U5]. Reuse: slack-board skill `slack-msg`; AGENTS rule "feature done = merged".

- [ ] **Step 0 (integrator, final Task):** confirm T8 done and every lane/seam below green; otherwise STOP.
- [ ] **Step 1:** Full suite once: `pueue add -g oas:test -- bash -lc 'cd /data/c4t/dev/worktrees/oas-dashboard && bun run typecheck && bun test'` -> exit 0 (compare failures with `main`; only new failures block).
- [ ] **Step 2:** Verifier loop (`verifier-loop` skill, @V) on the branch: provide user words ([U1]-[U7]), DoD list, proof file. Obey rejection; re-ask after every change. Write @V session id into this plan.
- [ ] **Step 3:** Merge to `main` (`git -C /data/c4t/dev/bhd/open-agent-sessions merge --no-ff feat/oas-dashboard`), re-run `bun test test/stats-*.test.ts test/dash-*.test.ts` on `main`, `git push origin main`. Precondition: D is on `main` and T8 is done ([U3] has no deferral); otherwise STOP and report blocked.
- [ ] **Step 4:** On main4: `cd /data/c4t/dev/bhd/open-agent-sessions && ops/deploy/oas-dash.sh`; then D: `ops/deploy/oas-host.sh bhd-main2` (D script) so main2 serves `stats --local-only --format rows`.
- [ ] **Step 5 (live proof = DoD D1-D12):** `curl -fsS https://bhd-main4.raven-tuatara.ts.net:18799/healthz` sha == main short sha; abw run of the design's proof step 4 (host chips main4 + main2 with numbers; group by project/agent/model; filter `agent=claude` + min tokens; temp bad host -> stale chip, page loads); `curl .../api/stats?groupBy=agent` has no `title`; CLI vs page equality for `group by agent`; screenshots saved in `flow/plans/proof/dashboard/`.
- [ ] **Step 6:** `pm2 delete oas-dash-illustrate && pm2 save`; update `_STATE.md` (pm2 `oas-dash`, serve `18799`, removed mockup `8791`); commit `docs: oas-dash live proof`.
- [ ] **Step 7:** Post progress in the Slack thread `1796628108.817049` (channel #open-agent-sessions) via `slack-msg`: URL, what shipped, proof file path, @V verdict. Post-deploy verifier pass on the live URL.

---

## Self-review
- **Spec coverage:** [U1] T9, T11, T12 (tokens, stack, deploy); [U2] T1-T7, T11; [U3] T7 (host name), T8; [U4] T3, T7, T11; [U5] T7 (CLI feature), T13 (mockup retired); gotchas G1 T11, G2 T3/T5, G3 T2, G4 T2, G5 T2, G6 T4/T9, G7 T8/T9, G8 T4/T7/T9, G9 T6, G10 T12, G11 T9/T12, G12 T9, G13 T7; assumptions A1 T5 benchmark, A2 T4, A3 T12 step (tailscale serve permission) checked in T13 step 4.
- **Type consistency:** `SessionStats`, `StatsQuery`, `Cell`, `StatsResult`, `QuotaStatus`, `HostState`, `HostView` names are defined once (T1, T6, T8, T9) and reused verbatim.
- **Plan size vs spec:** tasks carry signatures, assertions, and exact values only.
- **Open items:** none that intentions or the design do not answer; D dependency is explicit (T8 gate, C16).

## spb-gotcha-and-strip-loop
| round | plan SHA | gotcha (open/closed) | tech-lead (open/closed) | strip [OEn] removed | (a) | (a1) | (a3) | (b) | @V verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | c376150 | 2 open / 0 closed | 0 open / 0 closed | 0 removed, 1 open ([OE1]) | FAIL | FAIL | FAIL | FAIL | CONTINUE (verifier subagent, round 1, no separate session id) |

Open findings for round 2 (revise same plan file):
- F1 (a3) UI copy dev-explanation: hint `Set quota in oas.config.yaml` names an internal config file = banned shape (ui-plan.md "raw ... internal names", "how the product is operated"). Replace with end-user wording or remove the hint; add `oas.config`/`.yaml` to the T10 guard regex.
- F2 (a1) Parallel shape: total work > 1 day but plan has no lane declaration, no per-seam integration Task, no final integrator Task, no `NO SPLIT: <reason>`. Add lanes (e.g. T4/T5 extractors, T9-T11 dash) + integrator Task, or write `NO SPLIT: <reason>`.
- F3 (a) DoD D3/D4/D5/D9 need main2 (T8) but T13 step 3 allows shipping without D. [U3] has no user deferral. Make D merge an explicit blocking prerequisite (or cite a user deferral) so DoD and C16 do not contradict.
- F4 (a) T12/T13 cite only goal words (unnumbered). Number them `[U6]` (goal words) and `[U7]` (order words) in `flow/intentions/2026-12-07-dashboard.md` (append-only) and cite.
- OE1 (b) `day` axis (and `Day` label) has no `[U#]` (U2 names project / cli agent / model; U3 adds host). Cite a `[U#]` or strip it from T1/T3/T10 copy/tests.
| 2 | 7dafec0 | 0 open known (F1, F2, F3, F4 resolved in plan; independent gotcha-coverage reviewer NOT run) | independent tech-lead review NOT run | OE1 resolved by stripping `day` axis/label/test (no [U#]); independent cite-strip NOT run | UNPROVEN | UNPROVEN | UNPROVEN | UNPROVEN | CONTINUE (writer self-check only; no independent reviewer or @V session available in this run) |

Round 2 changes: F1 hint removed + guard regex extended (`oas.config`, `.yaml`, `.yml`, `config file`, `env var`); F2 `## Lanes and seams` added (scaffold T1, lanes A/B/C, seams T7-T11, final integrator T13); F3 T8 = blocking prerequisite for T13, C16 and T13 step 3 rewritten; F4 `[U6]`, `[U7]` appended to intentions and cited in T12, T13, D13.
Open for round 3: independent `/gotcha-coverage`, `/spb-tech-lead-review`, `/cite-strip-cost-audit` on `7dafec0`, then independent @V exit judge. Writer cannot judge its own revision.

| 3 | 5e1927b | 1 open (G-R3-1 N+1 `git` spawn per session in `resolveProject`, no per-cwd memo; plan T2/T4) | 1 open should (TL-R3-1 same as G-R3-1: memoize `resolveProject` by cwd, planned file `src/stats/project.ts`) | 2 open ([OE2] range select / `--since` and [OE3] coverage popover + `oas.config.yaml` claude/`pi:omo` edits cite only unnumbered agent callouts, no `[U#]`) | FAIL (coverage D11/C11/G13 and range select unmapped to `[U#]`) | PASS (lanes + seams + integrator T13) | PASS (`## UI plan` present, 8 rows with WHY + practice, 0 dev-explanation strings, guard T10, UI DoD D5/D6/D9/D10/D12) | FAIL (OE2, OE3 open) | CONTINUE (single-agent round: no independent reviewers or @V session spawnable in this run; no session id) |

Round 3 open findings (revise same plan file):
- G-R3-1/TL-R3-1: `resolveProject` spawns `git rev-parse` per session (thousands of sessions = N+1 subprocesses, 2 s timeout each). Add per-run memo `Map<realpath(cwd), string|null>` in `src/stats/project.ts` + RED test (2 sessions same cwd -> 1 spawn).
- OE2: time range select (`Last 7/30/90 days`, `All time`) and `--since` have no `[U#]`. Cite one or strip to fixed "all time" with no picker.
- OE3: coverage popover (UI row 7), D11, C11, G13, and `oas.config.yaml` claude/`pi:omo` edits cite the unnumbered mockup callouts (agent-written, not user words). Append the callout as `[U8]` only if user said it; else strip popover, keep only the stderr row count line, or cite `[U2]` (project/agent axes need the agents enrolled) in T7.
- Hygiene: coverage popover text `No sessions found for claude` uses raw agent id; use the agent display name.

| 4 | 0911b5c | 4 open (G-R3-1 memo, OE2, OE3, coverage-popover raw agent id) all still unrevised in plan | 1 open should (TL-R3-1 memo `resolveProject`) | 2 open ([OE2], [OE3]) | FAIL | PASS (lanes, seams, T13 integrator) | PASS (`## UI plan` present, DoD/Stories/Cases present; popover raw-id copy open) | FAIL | CONTINUE (verifier, no session id; plan SHA 0911b5c has no revision after round-3 findings) |

Round 4 open findings (unchanged, revise same plan file before round 5): memoize `resolveProject` by realpath(cwd) + RED test (2 sessions same cwd -> 1 spawn); cite `[U#]` for range select/`--since` or strip to all-time; cite `[U#]` for coverage popover/D11/C11/G13 (T7 still cites "mockup callouts") or strip to stderr row counts; coverage popover copy uses agent display name.

| 5 | ef67264 | 3 open (G-R3-1 no `resolveProject` memo; coverage popover raw agent id; D11/C11/G13 uncited) | 1 open should (TL-R3-1 memo) | 2 open ([OE2] range select/`--since`, [OE3] coverage/`mockup callouts` T7 cite) | FAIL | PASS | PASS (UI plan, DoD, stories, cases present; 1 copy defect: raw agent id in popover) | FAIL | CONTINUE (@V, no session id; plan content unchanged since 0911b5c, round-4 findings still unrevised) |

| 6 | 1932070 | 3 open (G-R3-1 no `resolveProject` memo T2/T4; coverage popover raw agent id; D11/C11/G13 uncited) | 1 open should (TL-R3-1 memo) | 2 open ([OE2] range select/`--since`; [OE3] coverage + "mockup callouts" T7 cite) | FAIL | PASS | PASS (UI plan, DoD, stories, cases present; 1 copy defect: popover `claude` raw agent id) | FAIL | CONTINUE (@V single-agent check, no session id; plan body unchanged since 5e1927b, only ledger rows added; round-3 findings still unrevised) |

Round 6 required action: the WRITER must revise the plan body (memoize `resolveProject` by realpath(cwd) + RED test; cite `[U#]` for range select/`--since` or strip to all-time; cite `[U#]` for coverage D11/C11/G13 or strip to stderr row counts; popover uses agent display name). Ledger-only commits do not advance the loop. Escalate to @metis: same findings reopened 3+ rounds.

| 7 | 1932070 | 3 open (G-R3-1 no `resolveProject` memo; popover raw agent id line 124; D11/C11/G13 uncited, T7 line 266 cites "mockup callouts") | 1 open should (TL-R3-1 memo) | 2 open ([OE2] range select/`--since` lines 125,274; [OE3] coverage) | FAIL | PASS | PASS (DoD, Stories, Cases, UI plan present; 1 copy defect line 124) | FAIL | CONTINUE (@V single-agent grep check on committed SHA 1932070; plan body unchanged since 5e1927b; no session id) |

| 8 | f898d65 | 3 open (G-R3-1 no `resolveProject` memo; popover raw agent id line 124; D11/C11/G13 uncited, T7 line 266 "mockup callouts") | 1 open should (TL-R3-1 memo) | 2 open ([OE2] range select/`--since` lines 125,274; [OE3] coverage) | FAIL | PASS | PASS (DoD, Stories, Cases, UI plan present; 0 dev-explanation strings except raw-id copy line 124) | FAIL | CONTINUE (@V single-agent grep check on committed SHA f898d65; plan body diff vs 5e1927b = ledger rows only; no session id). Required: WRITER revises plan body, then rerun; same findings open 6 rounds, escalate @metis. |

## Round 9 revision (writer; against findings F1-F4, OE1 and still-open round 3-8 items)
- F1/F2/F3/F4/OE1: verified closed in body since round 2 (T10 guard regex lists `oas.config`/`.yaml`; `## Lanes and seams` + T13 integrator; T8 blocking prerequisite in T13 steps 0 and 3; `[U6]`/`[U7]` in intentions and cited; `day` axis stripped).
- G-R3-1/TL-R3-1: `resolveProject` per-run memo + RED test (same cwd -> 1 `git` spawn) added in T2.
- OE2: range select and `--since` stripped (fixed all-time view; no `[U#]` asked for a time window).
- OE3: coverage popover and dashboard `coverage` field stripped (also removes raw-id copy); stderr per-agent row counts kept, cited `[U2][U3]` in T7 and D11.
Independent gotcha-coverage, tech-lead, cite-strip and @V not run by the writer.

| 10 | 6c4918d | 0 open (G-R3-1 memo + RED test present T2 line 187/195; popover and `coverage` UI field stripped; stderr counts cited [U2][U3]) | 0 open block/should (TL-R3-1 closed) | 0 removed, 0 open (OE2 `--since`/range stripped; OE3 popover stripped; OE1 `day` stripped) | PASS (D11/C11/G13 cite [U2][U3]; T12/T13 cite [U6][U7], present in intentions) | PASS (lanes A/B/C, seams T7-T11, integrator T13) | PASS (`## UI plan` present, DoD/User stories/Cases present, 0 dev-explanation strings, guard T10 regex incl. `oas.config`/`.yaml`) | PASS (no un-cited piece) | EXIT (@V single-agent read of committed SHA 6c4918d; reviewers not independently spawnable in this subagent run; no session id) |

---

## Scaffold contract (LOCKED by Task 1; the ONLY shared brief for RED and GREEN)
Scaffold commit subject: `scaffold(oas-dashboard): contract types + fail-loud stubs`. Branch `feat/oas-dashboard`. Lock SHA = that commit (returned to the lead). Every stub body is `throw new Error("NOT_IMPLEMENTED: oas-dashboard <name>")`. RED writes failing tests against these signatures and MUST see a `NOT_IMPLEMENTED` failure. GREEN replaces bodies only; any signature change = contract-v2 (stop, tell the lead). Stack note: this repo has no DB, Prisma or SPA; the "FE" is one static `src/dash/page.html` (vanilla JS) fed by `src/dash/types.ts`. No lint script exists; the LOCK gate = `bun run typecheck` + `bun test` (baseline failures listed at the end).

### C1. Types and constants (REAL code, not stubs): `src/stats/types.ts`
| Symbol | Kind | Notes |
|---|---|---|
| `Axis`, `Metric`, `TokenCounts`, `SessionStats`, `AdapterSessionStats`, `StatsQuery`, `Cell`, `StatsGroup`, `StatsResult`, `QuotaCap` | types | exactly as Task 1 "Interfaces" |
| `QuotaStatus`, `HostStateName`, `HostState`, `CollectResult`, `StatsSnapshot` | types | `CollectResult = { rows; hosts: HostState[]; coverage: Record<host, Record<"agent:alias", number>> }` (T7, T8, T9) |
| `STATS_AXES`, `STATS_METRICS`, `QUOTA_PERIODS` | const | display order; single source for parse, validate, UI |
| `DEFAULT_GROUP_BY=["agent"]`, `DEFAULT_METRICS=["sessions","tokens"]`, `MAX_GROUP_AXES=2` | const | defaults when flag/param absent |
| `STATS_EXIT_OK=0`, `STATS_EXIT_FAILURE=1`, `STATS_EXIT_ARG=2` | const | `runStats` exit codes (C12) |
| `STATS_ERR` = `STATS_TOO_MANY_AXES`, `STATS_UNKNOWN_AXIS`, `STATS_UNKNOWN_METRIC`, `STATS_BAD_MIN`, `STATS_BAD_WHERE`, `QUOTA_UNKNOWN_METRIC`, `QUOTA_BAD_LIMIT`, `QUOTA_BAD_PERIOD` | const | `StatsArgError.code`, quota config errors |
| `NOT_IMPLEMENTED_PREFIX` | const | `"NOT_IMPLEMENTED: oas-dashboard"` (RED asserts failure message starts with it) |

`src/dash/types.ts` (REAL): `HostView {name,state,chip}`, `QuotaView {status,text}`, `StatsApiResponse {result,hosts,quota,generatedAt}`, `ApiErrorResponse {error}`, `HealthzResponse {sha,refreshedAt,ok}`, `CellView {text,hint?}`, consts `DASH_DEFAULT_PORT=8797`, `DASH_DEFAULT_HOST="127.0.0.1"`, `DASH_DEFAULT_REFRESH_MS=300000`, `DASH_TAILNET_HTTPS_PORT=18799`.
`src/dash/copy.ts` (REAL constants): `PAGE_TITLE`, `EMPTY_TABLE`, `NA_TEXT`, `PARTIAL_MARK`, `PARTIAL_HINT`, `QUOTA_UNSET`, `ERROR_BANNER`, `RETRY_LABEL`, `AXIS_LABELS`, `METRIC_LABELS` = the UI-plan copy table verbatim. Do NOT put any word of the T10 guard regex in `copy.ts` (comments included).
`src/dash/api.ts` (consts REAL): `ROUTE_PAGE="/"`, `ROUTE_STATS="/api/stats"`, `ROUTE_HEALTHZ="/healthz"`.
`src/cli/stats.ts` (REAL): `STATS_FORMATS=["json","text","rows"]`, `StatsFormat`, `StatsIo {out(s),err(s)}`.
`src/config/types.ts` (EDITED): `Config.quota?: QuotaCap[]`, `Config.host_name?: string`.
`src/core/types.ts` (EDITED): `Adapter.getSessionStats?(): AdapterSessionStats[]`, `AdapterHandle.getSessionStats?(): AdapterSessionStats[]`.
`src/core/registry.ts:163` (EDITED, final): `buildHandle` passes `getSessionStats` through (`undefined` when the adapter lacks it). No adapter defines it yet, so existing behaviour is unchanged.

### C2. Query grammar (shared by CLI flags and page query string)
- `group-by` / `groupBy`: csv of axes (1-2). Default `agent`.
- `metric`: csv of metrics. Default `sessions,tokens`.
- `where`: `axis=v1,v2;axis2=v3` (`;` between axes, `,` between values).
- `min`: `metric=N;metric2=M` (N numeric >= 0).
- Error text: one line `<what is wrong>: "<bad token>"`; `StatsArgError.token` holds the token, `.code` a `STATS_ERR` value.
- Group display value for a null axis value = `n/a` (`NA_TEXT`).

### C3. Item table: file::symbol, signature, behaviour, Task, GREEN call sites, RED test file
Paths are relative to the worktree. "RED file" = the NEW test file RED creates (no existing test file covers new modules); extra rows name EXISTING files RED must extend.

| # | file::symbol | signature | expected behaviour (plan Task, cite) | GREEN wires / owns | RED file |
|---|---|---|---|---|---|
| 1 | `src/stats/project.ts::resolveProject` | `(cwd: string\|null\|undefined, opts?: ResolveProjectOptions): string\|null` | realpath then git worktree -> repo dir basename; else basename; `null` empty; memo per realpath, one git spawn per distinct cwd (`opts.gitCommonDir` injectable, `opts.memo` injectable). T2 [U2] G5 | body only | `test/stats-helpers.test.ts` |
| 2 | `src/stats/project.ts::clearProjectMemo` | `(): void` | clears default module memo (tests). T2 | body only | `test/stats-helpers.test.ts` |
| 3 | `src/stats/duration.ts::activeDurationMs` | `(timestamps: string[], capMs?: number): number\|null` | sorted gaps capped at `DEFAULT_GAP_CAP_MS` (1_800_000); `null` for < 2 valid. T2 [U2] G3 | body only | `test/stats-helpers.test.ts` |
| 4 | `src/stats/tools.ts::classifyTool` | `(name: string): ToolClass` | `mcp__<server>__<tool>` -> mcp, else tool; `mcp__` alone -> tool. T2 G4 | body only | `test/stats-helpers.test.ts` |
| 5 | `src/stats/aggregate.ts::aggregateStats` | `(rows: SessionStats[], query: StatsQuery): StatsResult` | T3 [U4] G2: metric rules + null/partial + where + min + sort desc first metric, nulls last; empty rows -> `groups:[]`, `sessionCount:0`; `totals` uses the same cell rules over filtered rows | body only | `test/stats-aggregate.test.ts` |
| 6 | `src/stats/aggregate.ts::parseStatsArgs` | `(opts: Record<string,string\|number\|boolean>): StatsQuery` | T3 + C2 grammar; throws `StatsArgError` | body only | `test/stats-aggregate.test.ts` |
| 7 | `src/stats/aggregate.ts::StatsArgError` | `class (code: StatsErrorCode, token: string, message: string)` | REAL class (not a stub) | none | `test/stats-aggregate.test.ts` |
| 8 | `src/stats/aggregate.ts::sessionMetricValue`, `::sessionAxisValue` | `(row, metric): number\|null`, `(row, axis): string\|null` | helper seam: reused by `evaluateQuota` and `aggregateStats`; metric rules from T3 | body only | `test/stats-aggregate.test.ts` |
| 9 | `src/stats/quota.ts::validateQuotaCaps` | `(raw: unknown): QuotaCap[]` | T6 G9: unknown metric -> `quota[<i>].metric "<x>" is not a known stat` (code `QUOTA_UNKNOWN_METRIC`); limit > 0; per in day/week/month; `undefined` -> `[]` | body; **call site** `src/config/validate.ts:14-60` (`validateConfig`): all three returns (`:16`, `:60`, and the `agents === undefined` return) must also carry `quota` (via `validateQuotaCaps(raw.quota)`) and `host_name` (string, trimmed, non-empty) | `test/stats-quota.test.ts`; EXTEND `test/config.test.ts` for the `validateConfig` carry-through |
| 10 | `src/stats/quota.ts::evaluateQuota` | `(rows: SessionStats[], caps: QuotaCap[], now: Date): QuotaStatus[]` | T6: window start of current day/week/month of `now` (week starts Monday UTC); `ratio = used/limit`; `used:null` when all null; `agent`/`model` filters | body only | `test/stats-quota.test.ts` |
| 11 | `src/stats/rowcache.ts::createRowCache` | `(cacheDir: string): RowCache` | T4 G6: keyed by `computeFingerprint(path,size,mtimeNs,ROWCACHE_PARSER_VERSION)` (`src/skill-usage/cache.ts:169`); file `0600`; `flush` persists | body only | `test/stats-extract-jsonl.test.ts` |
| 12 | `src/stats/extract/claude.ts::extractClaudeStats` | `(filePath: string, entry: OtherAgentEntry): AdapterSessionStats` | T4 [U2]: tokens sum `message.usage` (`total=in+out`), last `message.model`, tools/mcp/skills, `activeMs`; bad line skipped | body; **call site** `src/adapters/claude.ts:85` (object returned by `createClaudeAdapter`): add `getSessionStats` iterating `collectJsonlFiles` + rowcache | `test/stats-extract-jsonl.test.ts`; EXTEND `test/claude-adapter.test.ts` (no regression + `getSessionStats` defined) |
| 13 | `src/stats/extract/pi.ts::extractPiStats` | `(filePath: string, entry: OtherAgentEntry): AdapterSessionStats` | T4: header cwd, `model_change.modelId`, `usage`, `toolCall` names, skills via `extractSkillReads` (`src/skill-usage/parser.ts:73`) | body; **call site** `src/adapters/pi.ts:114` | `test/stats-extract-jsonl.test.ts`; EXTEND `test/pi-adapter.test.ts` |
| 14 | `src/stats/extract/grok.ts::extractGrokStats` | `(dir: string, entry: OtherAgentEntry): AdapterSessionStats` | T4 A2: `summary.json info.cwd`; model/tokens from `chat_history.jsonl` else `null` | body; **call site** `src/adapters/grok.ts:146` | `test/stats-extract-jsonl.test.ts`; EXTEND `test/registry-grok.test.ts` |
| 15 | `src/stats/extract/codex.ts::extractCodexStats` | `(dbPath: string, entry: AgentEntry, opts?: {rolloutTools?: boolean}): AdapterSessionStats[]` | T5 A1: `threads` table; `rolloutTools` default `false` (tools/mcp/skills `null`) until benchmark | body; **call site** `src/adapters/codex.ts:68` | `test/stats-extract-sqlite.test.ts`; EXTEND `test/codex-adapter.test.ts` |
| 16 | `src/stats/extract/hermes.ts::extractHermesStats` | `(dbPath: string, entry: AgentEntry): AdapterSessionStats[]` | T5 G2: zero tokens + `tool_call_count>0` -> `tokens:null` | body; **call site** `src/adapters/hermes.ts:144` | `test/stats-extract-sqlite.test.ts`; EXTEND `test/hermes-adapter.test.ts` |
| 17 | `src/stats/extract/zcode.ts::extractZcodeStats` | `(dbPath: string, entry: AgentEntry): AdapterSessionStats[]` | T5: `tokens:null`, tool counts from `tool_usage` | body; **call site** `src/adapters/zcode.ts:163` | `test/stats-extract-sqlite.test.ts`; EXTEND `test/registry-zcode.test.ts` |
| 18 | `src/stats/extract/opencode.ts::extractOpencodeStats` | `(dbPath: string, entry: AgentEntry): AdapterSessionStats[]` | T5: `session(directory, model)`, `tokens_*`, tool `part` rows | body; **call sites** `src/adapters/opencode.ts:185` (db variant) and `:229` (jsonl variant: may omit `getSessionStats`, then coverage 0) | `test/stats-extract-sqlite.test.ts`; EXTEND `test/opencode-adapter.test.ts` |
| 19 | `src/stats/collect.ts::resolveHostName` | `(config: {host_name?: string}): string` | T7: `host_name ?? os.hostname().split(".")[0]` | body only | `test/stats-collect.test.ts` |
| 20 | `src/stats/collect.ts::collectLocalStats` | `(registry: AdapterRegistry, host: string): {rows; coverage}` | T7 G13: coverage key `<agent>:<alias>`; hookless adapter 0; error -> stderr line naming key, continue; stamps `host` | body only | `test/stats-collect.test.ts` |
| 21 | `src/stats/collect.ts::writeSnapshot`, `::readSnapshot` | `(host, rows, dir?): void`, `(host, dir?): StatsSnapshot\|null` | T7 G8: `<dir>/<host>.json`, mode `0600`, no `title` key; default dir `~/.cache/oas/stats` (`DEFAULT_SNAPSHOT_DIR_SUFFIX`) | body only | `test/stats-collect.test.ts` |
| 22 | `src/cli/stats.ts::runStats` | `(argv: Record<string,string\|number\|boolean>, io?: StatsIo): Promise<number>` | T7 [U2][U4] C12 C15: flags `group-by metric where min format local-only`; exit 2 + one-line stderr on `StatsArgError`; `--format rows` raw `SessionStats[]`; per-agent counts to stderr; stdout = result only. T8 swaps to `collectAllStats` unless `local-only` | body; **call site** `bin/oas:1001` (add `if (command === "stats")` next to `config`, using `parseArgs` at `bin/oas:350`; exit with the returned code) and `showHelp` at `bin/oas:685` (list flags); EXTEND `test/cli-help-output.test.ts` for the help lines | `test/cli-stats.test.ts` |
| 23 | `src/stats/hosts.ts::collectAllStats` | `(config: Config, registry: AdapterRegistry, opts: {localOnly?: boolean}): Promise<CollectResult>` | T8 [U3] G1 G5 G7: always `--local-only` on remote calls; fail -> stale/offline + stderr line | body (BLOCKED on D merged; T13 gate C16) | `test/stats-hosts.test.ts` |
| 24 | `src/dash/config.ts::getDashConfig` | `(): {port: number; host: string}` | T9 G12: only reader of `OAS_DASH_PORT`/`OAS_DASH_HOST`; defaults 8797 / `127.0.0.1`; invalid port -> Error naming the key | body only | `test/dash-config.test.ts` |
| 25 | `src/dash/server.ts::startDash` | `(opts: StartDashOptions): DashHandle` | T9 G6 G7 G8 G11: `GET /` page, `GET /api/stats` (`StatsApiResponse`), `GET /healthz` (`HealthzResponse`); aggregate cached rows per request; one in-flight refresh; bad query -> 400 `ApiErrorResponse` | body; **call site** `bin/oas` `dash serve --port --host` (GREEN adds `if (command === "dash")` after the `stats` branch; reads `getDashConfig()`, `git rev-parse --short HEAD`) | `test/dash-server.test.ts` |
| 26 | `src/dash/api.ts::statsQueryToSearch`, `::searchToStatsOpts` | `(query: StatsQuery): URLSearchParams`, `(params: URLSearchParams): Record<string,string>` | C2 grammar codec; `groupBy` <-> `group-by`; server calls `parseStatsArgs(searchToStatsOpts(url.searchParams))` | body only | `test/dash-server.test.ts` |
| 27 | `src/dash/copy.ts::hostChip` | `(state: HostState, now: Date): string` | T10: `main2 · 12 min ago`; stale/offline `main2 · offline · cached 3 h ago` | body only | `test/dash-copy-guard.test.ts` |
| 28 | `src/dash/copy.ts::cellText` | `(cell: Cell, metric: Metric): CellView` | T10 G2: null -> `{text:"n/a", hint:"This agent does not store tokens"}` (metric label lower-case); partial -> text ends with `~`, hint `PARTIAL_HINT`; number formatting is plain (`1.2M`, `45 min` for duration) | body only | `test/dash-copy-guard.test.ts` |
| 29 | `src/dash/copy.ts::quotaText` | `(status: QuotaStatus\|null): string` | T10: `null` -> `No cap set`; else `1.2M / 5M tokens this week` | body only | `test/dash-copy-guard.test.ts` |
| 30 | `src/dash/page.html` (NOT created by scaffold) | static page | T11 [U1][U2][U4]: GREEN of T11 creates it; absence is the RED reason for the T10 guard (a) and `test/dash-page.test.ts`. DOM contract below | create | `test/dash-page.test.ts`, `test/dash-copy-guard.test.ts` |
| 31 | `ops/deploy/oas-dash.sh`, `ops/deploy/ecosystem.oas-dash.cjs` (NOT created by scaffold) | script | T12 [U6]: `oas-dash.sh [--dry-run]`; GREEN creates; absence is the RED reason | create | `test/dash-deploy-script.test.ts` |

### C4. Page DOM contract (T11 GREEN builds, T11 RED asserts on the served HTML)
`<title>OAS usage</title>`; root `<html data-style="linear">`; `<h1>` = `PAGE_TITLE`; ids: `host-chips`, `filter-chips`, `axis-select` (native `<select>` with `<label for="axis-select">`), `axis2-select`, `metric-list` (checkbox group), `quota-tiles`, `stats-table` (inside an `overflow-x:auto` container), `result-count` (`aria-live="polite"`), `error-banner` (`role="alert"`, button text `Try again`), `empty-state`. Page fetches `/api/stats` with the C2 grammar and renders only server strings (`HostView.chip`, `CellView.text/hint`, `QuotaView.text`).

### C5. Existing test files RED must extend (summary)
`test/config.test.ts` (quota + host_name carry-through, item 9), `test/cli-help-output.test.ts` (stats flags in help, item 22), `test/claude-adapter.test.ts`, `test/pi-adapter.test.ts`, `test/registry-grok.test.ts`, `test/codex-adapter.test.ts`, `test/hermes-adapter.test.ts`, `test/registry-zcode.test.ts`, `test/opencode-adapter.test.ts` (each: `getSessionStats` defined after GREEN, existing assertions unchanged). Fixtures: only inside the new tests' own temp dirs plus `test/helpers/test-db.ts` (EXISTING helper) for SQLite fixtures; JSONL fixtures under `test/fixtures/stats/` are created by RED (new directory, hand-written, no real content).

### C6. Not wired by scaffold (GREEN must wire; each would change existing working behaviour)
- Adapter `getSessionStats` definitions (items 12-18): `test/stats-contract.test.ts` asserts the claude adapter has none until GREEN.
- `bin/oas` commands `stats` and `dash` (items 22, 25) and help text.
- `src/config/validate.ts` quota + host_name carry-through (item 9).
- `oas.config.yaml` claude entries + `pi:omo` repair (T7), `hosts:` main2 (T8).

### C7. LOCK gate evidence (scaffold)
- `bun run typecheck` exit 0.
- `bun test test/stats-contract.test.ts` 2 pass.
- Full `bun test` via `pueue` group `oas:test`: 2087 pass / 12 fail; all 12 fail identically on base `5341025` or are load-flaky (show-alias, 2 tests pass in isolation). Baseline-failing files: `cli-gap11-project-scope`, `cli-session-list-routing`, `cli-gaps-edge-cases-4` (buildForkChain), `cli-gap9-show-alias` (flaky under load). Only NEW failures block GREEN/integrator.
- `bun test` with `bash -c` wrapper prints bun help in this host; run `pueue add -g oas:test -w <worktree> -- /home/bhd/.bun/bin/bun test`.
