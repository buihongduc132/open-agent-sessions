# `oas skills` + usage heatmap — Implementation Plan (rev 3)

- Method: `superpower-writing-plans` (spb family; Overrides 5, 13, 14) with the `_single-authority` gate.
- Ask: Slack #bhd-notes thread `1798112018.298829` (BN-141, parent title "Skill cmd cleanup").
- Worktree · Branch · Base: `/data/c4t/dev/worktrees/oas-skills` · `feat/oas-skills` · c5cf638. Second repo: `/data/c4t/dev/worktrees/cli-agent-cmd-usage-heatmap` · `feat/illustrate-usage-heatmap` · 2a3c8dd.

**Goal:** show which cmd-pallet commands and skills were used in the last 45 days, by which session, harness and machine, and which were used least or never.

**Architecture:** `oas skills` reads every session store on a machine, keeps each use in a small local ledger (transcripts are deleted after about 30 days), pulls the other machines over the existing ssh runner, and joins the uses with the catalog of cmds and skills. A generic illustrate kit turns that report into one self-contained heatmap page. A daily job refreshes ledger and page.

**Tech Stack:** Bun + TypeScript + bun:sqlite (`oas`); Python 3 stdlib + vanilla JS (kit); cron; the shared probe server.

## User words (verbatim, 2026-12-24 18:36 ICT)
- [U1] "use oas. Or update it to be able to read cmd pallet , skill use."
- [U2] "Then make the :cmd-pallet-illustrate-context: to be able to shows heatmaps Of cmd skill being use."
- [U3] "Also cmd skill that having least or never been use in last 45 days."
- [U4] "The illustrations should also be able to tell which session, harness using them."

## Baseline (measured 2026-12-24)
- B1 `oas stats --metric skills` gives one count per session, no name + time + session. Only the claude extractor (`Skill` tool) and the pi extractor (reads of `SKILL.md`) fill it; the grok extractor declares an empty record; the rest return null. Commands are not counted.
- B2 `scripts/skill-usage-heatmap.ts` + `src/skill-usage/{analyzer,fuzzy,inventory,parser}` read pi sessions only (40 pi files on main4 in 45 days, 15,729 claude files). Outside their tests only `parser.ts::extractSkillReads` (pi stats) and `cache.ts::computeFingerprint` (stats, pi-digest) have callers. No other repo imports them.
- B3 Claude Code deletes transcripts after about 30 days (main4 `clipwx` starts 2026-11-28, main2 `clipwx` 2026-12-22). `~/.claude/history.jsonl` (typed prompts + sessionId) goes back to 2026-07; between 2026-11-09 and 2026-11-28 it holds about 45 uses of a cmd or skill.
- B4 27.7 GB of claude transcripts on main4; a prototype with a line pre-filter took 63 s.
- B5 Record shapes that hold a real use, per harness:

| harness | store | tool calls | typed |
|---|---|---|---|
| claude | `~/.claude*/projects/**/*.jsonl` | `assistant.message.content[] tool_use {name,input}` | `attachment` with hook context; `user` text that is not a tool result, not `isMeta`, not `isSidechain`; `history.jsonl` |
| codex | `~/.codex*/sessions/**/*.jsonl` | `response_item` `function_call {name, arguments}`; `custom_tool_call {name: "exec", input}` = JavaScript that calls `tools.<name>({...})`, shell text in `cmd:"…"` or `` cmd:`…` `` | `response_item` message role `developer` (hook marker) and `user` |
| agy | `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript_full.jsonl` | `tool_calls[] {name,args}`: `read_file{Path}`, `run_command{CommandLine}`, `write_file`, `edit_file`, `call_mcp_tool{ServerName,ToolName,Arguments}` | `SYSTEM_SDK` / `SYSTEM` content (hook marker); `USER_INPUT` content |
| hermes | `~/.hermes/state.db`, `~/.hermes/profiles/*/state.db` | `messages.tool_calls` JSON: `skill_view`, `read_file`, `terminal`, `patch`, `write_file`, `skill_manage` | `messages` role `user` |
| zcode | `~/.zcode/cli/db/db.sqlite` | `part.data` `{type:"tool", tool, state.input}`: `Skill`, `Read`, `Bash`, `Edit`, `Write` | `part` type `text` of a message with role `user` |
| pi | `~/.pi/agent/sessions/**/*.jsonl` | `toolCall {name, arguments}` | `message` role `user` |
| grok | `~/.grok/sessions/**/chat_history.jsonl` | `tool_calls[]` | `user` text inside `<user_query>` only |
| opencode | `~/.local/share/opencode/opencode.db` | `part.data` `{type:"tool", tool, state.input}` | `part` type `text` of a user message |
- B6 `oas usage` (src/usage) owns store discovery, ssh fleet pull, window parsing and Slack ledger links.
- B7 The shared skills are the 122 top-level `~/.agents/skills/<name>/SKILL.md` (claude, codex, agy and grok link to that dir) plus the top-level `~/.pi/agent/skills/<name>/SKILL.md` that are not among them (7, for example `api-route-probe`). A deeper `SKILL.md` under a top-level skill is a part of that skill and counts for it. Files under `.system`, `.trash` or `synced` have no parent: they keep their own dir name and show as `unlisted`.
- B8 120 of the 122 skill dirs link into `~/.cache/cmd-pallet/skills-repo`, a shallow clone with 1 commit. The full history is in `~/Documents/Projects/bhd/cli-agent-skills` (not shallow, same origin).

## Capability ledger
| capability (verb+object) | every existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| detect a skill use in a tool call | `src/stats/extract/claude.ts` (Skill), `src/skill-usage/parser.ts::extractSkillReads` (used by `src/stats/extract/pi.ts`), `src/skill-usage/analyzer.ts` | 3 | `src/uses/detect.ts::detectToolUse` | RT1 |
| list the skills that exist | `src/skill-usage/inventory.ts` | 1 | `src/uses/catalog.ts` | RT2 |
| report skill use over time | `scripts/skill-usage-heatmap.ts` + `src/skill-usage/analyzer.ts` (pi only) | 1 | `oas skills` + kit `usage_heatmap` | RT2 |
| discover stores, pull fleet, parse window, read Slack links | `src/usage/collect.ts`, `src/usage/window.ts`, `src/usage/attribute.ts::readLedgerLinks`, `src/stats/hosts.ts::defaultRunRemote` | 1 | same (imported) | - |
| count calls of the cmd-pallet CLI | `cmd-pallet/src/usage.ts` (per host-hour, no session) | 1 | same; it cannot answer [U4] | - |

## Retire items
- RT1: the stats extractors of claude and pi take names from `detectToolUse`; their own matching code is deleted. Meaning of the stats metric `skills` becomes "cmd and skill loads (called + read)": `ROWCACHE_PARSER_VERSION` → `stats-2`, dashboard label "Skill calls" → "Cmd / skill loads", CHANGELOG line. The grok empty record stays (no change). Check: `rg -n 'extractSkillReads|=== "Skill"' src/stats` empty; stats tests green.
- RT2: delete `src/skill-usage/` (analyzer, fuzzy, inventory, parser, types, index, cache), `test/skill-usage/`, `scripts/skill-usage-heatmap.ts`. `computeFingerprint` moves unchanged to `src/shared/fingerprint.ts` with its tests. The fuzzy text-mention matcher goes too: it has no caller outside this library; the PR text says so. The AGENTS.md section "Skill Usage Analyzer" is replaced by 3 lines on `oas skills`. Check: `rg -l "skill-usage" src test scripts AGENTS.md` empty.

## Test ledger
| new test | old tests it overlaps | merge target | consolidate ticket |
|---|---|---|---|
| `test/uses/detect.test.ts` (reads of SKILL.md) | `test/skill-usage/parser.test.ts::extractSkillReads` | `test/uses/detect.test.ts` (old file deleted by RT2 in this change) | BN-141 |
| `test/uses/catalog.test.ts` | `test/skill-usage/inventory.test.ts` | `test/uses/catalog.test.ts` (old file deleted by RT2 in this change) | BN-141 |
- `test/uses/stats-meaning.test.ts` (new, RED): claude row counts a `SKILL.md` read and a cmd load in `skills`; `ROWCACHE_PARSER_VERSION` is `stats-2`; dashboard label is "Cmd / skill loads".
- `test/stats-extract-jsonl.test.ts` lines 117 and 237 assert the stats row, not detection; both stay and must stay green.

## Family table
| family | N seen | evidence |
|---|---|---|
| harness store reader | 8 | B5 |

## Family design
- (a) unified set: list the records of one store since a time and turn each into uses.
- (b) interface (`src/uses/readers.ts`):
```ts
export interface ReadResult { oldest: string | null; failed: string | null }
export type StoreReader = (store: StoreRef, since: string, ledger: UseLedger) => ReadResult; // never throws
export const READERS: Record<string, StoreReader>;
export function discoverStores(home: string): StoreRef[]; // B5 store column, one per real path; missing dir = not listed
```
- (c) variants: one function per harness. JSONL ones differ only in file list + `parseRecord(rec, fileState) -> { ts, refs }`; DB ones differ only in SQL + row mapper.
- (d) common: `src/uses/detect.ts` (rules), `src/uses/jsonl.ts::readNewLines`, `src/uses/ledger.ts`.
- (e) registration: member N+1 = 1 function + 1 `READERS` line + 1 `discoverStores` line.
- `discoverStores` needs no oas config: claude, agy and hermes profile dirs come from the existing `discoverClaudeStores` / `discoverAntigravityStores` / `discoverHermesStores` (called with an empty agent list), the rest are the fixed paths of B5 (codex: every `~/.codex*/sessions`, alias = dir suffix or `main`). Default paths that an adapter already resolves (`resolvePiPath`, `resolveGrokPath`, the zcode / opencode DB default) are imported from it, exported when needed, not typed again.

## Contract (types frozen in `src/uses/types.ts`)
**detect.ts** (pure)
- `detectToolUse(toolName: string, input: unknown): UseRef[]` · `detectInjected(text): UseRef[]` · `detectTyped(text): UseRef[]` · `normalizeName(raw): { kind: RefKind; name: string } | null`.
- D1 by name → called: `Skill{skill}`, `skill_view{name}`, any tool whose name ends `cmd_get{name}`, any that ends `cmd_palette{subaction: "read"|"run", name}`. `cmd_list`, `cmd_search`, `cmd_palette` list / help → nothing. `call_mcp_tool{ToolName, Arguments}` is unwrapped first (Arguments may be a JSON string).
- D2 file paths: `(.pi/agent/prompts | cli-agent-cmd/cmds/pi | .codex/prompts)/<name>.md` (top level, name not starting with `_`) → cmd. `skills/` path that ends `/SKILL.md` → skill; name = first segment after `skills/`, skipping `active` and `disable`; under `/.hermes/`, or when that segment starts with `.` or is `synced`, = the dir that holds `SKILL.md`. Brace lists expand: `skills/{a,b}/SKILL.md`, `prompts/{a,b}.md`.
  - read tools: `Read`, `read`, `read_file`, `view_file`, `read_multiple_files` → read. Write tools: `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `edit`, `write`, `edit_file`, `write_file`, `patch`, `apply_patch`, `skill_manage`, `replace_file_content`, `multi_replace_file_content`, `write_to_file` → edit (path arguments and patch headers, not file content).
- D3 shell tools: `Bash`, `bash`, `shell`, `exec_command`, `terminal`, `run_command`, `run_terminal_command`, `local_shell`, `Monitor`. The command text is taken from `command` / `cmd` / `CommandLine` (string or string array). Codex `exec`: every `tools.<name>({...})` call in the JavaScript is unwrapped, with `cmd` / `name` / `subaction` / `path` taken from double-quoted, single-quoted or template strings, then goes through D1-D3. When a `tools.exec_command` call has no literal `cmd:` string (shorthand `{cmd}`, arrays, helper variables), D3 runs on every string literal of that JavaScript.
  - Split on `&&`, `||`, `;`, `|`, newline. A segment counts when its first word (after `sudo`, `timeout N`, env assignments, `if`, `do`, `then`, `(`) is cat, bat, head, tail, less, nl, awk, or `sed` with `-n`. `sed -i` on such a path → edit. ls, rg, grep, git, wc, cp → nothing.
  - Before the split: simple `VAR=path` assignments are substituted, and after `cd <prompts dir>` a bare `<name>.md` counts as in that dir.
  - `cmd-pallet read|get|run <name>` → called.
- D4 one tool call with more than SCAN_LIMIT distinct items → every ref becomes `scan`.
- D5 same agent + session + item + how within 60 s = 1 use (hook marker + emoji of the same prompt; a store mirrored on 2 hosts). Counted in `excluded.duplicate`.
- D6 `read` of an item in a session that also has `edit` of it → `excluded.maintenance`.
- D7 only the B5 records are looked at. Tool output, system prompts, skill lists and sub-agent briefs never count.
- D8 typed text: `<command-name>/x</command-name>`; `:cmd-pallet-x:` not wrapped in backticks. With `[current message` in the text only the part after it counts. Texts that start with `# AGENTS.md instructions`, `<environment_context`, `<user_instructions`, `<system-reminder` or `<task-notification` do not count.

**ledger.ts** `openUseLedger(path?): UseLedger` — bun:sqlite, default `~/.local/share/oas/uses.sqlite`, dir 0700, file 0600, WAL, busy_timeout 10 s. `add(events)` = INSERT OR IGNORE on (agent, alias, session, ts, kind, name, how). `commitFile(path, state, events)` stores the read position and the events in ONE transaction. `fileState(path)` · `events(since, until)` · `oldest(agent, alias)` · `noteOldest(agent, alias, iso)` · `close()`.

**jsonl.ts** `readNewLines(file, state, needles, onRecord): FileState` — state = `{ size, offset, head, tail, sessionId, cwd }` (head / tail = sha1 of the first 4096 bytes and of the 4096 bytes before offset; same rule as usage plan A1.3). Stops at the last full line; an unfinished last line waits for the next run. Head or tail differs → read from 0. Only lines that hold a needle are parsed; `api-request-blob` lines are skipped.

**readers.ts** as Family design. Files with mtime before `since` are skipped. claude also reads `history.jsonl` next to each store (one per real path) for sessions without a transcript file: `display` → `detectTyped`, plus a leading `/name`. `oldest` = min of the oldest transcript record, history entry and ledger record.

**catalog.ts** `loadCatalog(opts?: { home?: string }): CatalogEntry[]` — cmds = top-level `*.md` of `~/.pi/agent/prompts` not starting with `_`; skills = B7. Hermes profile skills, plugin skills and pi package skills are not in the catalog; their uses show under `unlisted`. Family = the `cmd-family/*.yml` that lists the cmd. `addedAt` + `formerNames` from one `git log -M --diff-filter=AR --name-status` per repo: earliest add of that name in any dir; rename pairs with a different name are followed back. History source of an item = the repo of its real path when that repo is not shallow; else the first non-shallow repo `~/Documents/Projects/bhd/<repo name of its origin URL>` with the same origin; else none → `addedAt: null` → status `undated`, never `never`.

**report.ts** `buildSkillsReport({ payloads, offline, catalog, window, generatedAt, kind? }): SkillsReport` (pure). `any` → the kind that has the name; both → skill for called / read, cmd for typed; none → unlisted. A former name counts for the current item.

**collect.ts** `collectLocalUses(home, host, window, opts?): UsesPayload` · `collectFleetUses(config, home, window, opts?): Promise<{ payloads, offline }>`, remote args `skills --local-only --format events --since X --until Y`.

**cli/skills.ts** `runSkills(argv, io?, deps?)`: `oas skills [--since 45d] [--until] [--kind cmd|skill] [--status never|rare|used|new|undated] [--format json|text|events] [--local-only]`. Unknown flag or value → exit 2 naming it. Text output ends with the oldest record per source and every offline machine.

## Heatmap page data (frozen; kit input `--spec`) [U2][U3][U4]
```json
{ "title": "…", "subtitle": "…", "generated": "ISO", "unit": "session",
  "days": ["2026-11-10", "…"],
  "groups": [{"id": "cmd", "label": "Commands"}],
  "dims": [{"id": "harness", "label": "Harness"}, {"id": "machine", "label": "Machine"}],
  "statuses": [{"id": "never", "label": "Never used", "help": "…"}],
  "items": [{"id": "cmd:x", "group": "cmd", "name": "x", "family": "spb", "desc": "…", "status": "never", "added": "2026-10-01", "last": null, "tags": ["legacy"]}],
  "records": [{"item": "cmd:x", "day": "2026-12-01", "ref": "<session id>", "dims": {"harness": "claude", "machine": "bhd-main4"}, "label": "<project>", "how": "typed 1, read 2", "last": "ISO", "link": "https://… or null"}],
  "evidence": [{"label": "claude clipwx on bhd-main4", "oldest": "ISO or null", "gap": true, "failed": null}],
  "warnings": ["bhd-pad1 was offline: …"] }
```
- K1 kit `cmds/pi/_script/illustrate-kits/usage_heatmap.py` (+ `usage_heatmap.example.json`): `--spec S --out O [--style-css C]`; no project words in it; spec text is escaped (`</script>` safe); unknown item id in a record → exit 2.
- K2 `cmds/pi/_script/illustrate-usage/build.py`: `[--in report.json] [--since 45d] [--out DIR] [--oas PATH]`. Mapping SkillsReport → spec: item id `<kind>:<name>`; record per `rows[]`; `harness` = agent, `machine` = host; `link` = `https://dy-swarm.slack.com/archives/<channel>/p<ts without dot>` when `thread` is set; `gap` = source `oldest` later than window start; `warnings` = offline hosts + failed sources. Default oas = `~/.oas/bin/oas`, default out = `/data/apps/cmd-pallet/cmd-skill-usage/`. oas failure, invalid JSON or 0 rows → non-zero exit, old page kept; write = temp + rename.
- K3 `cmds/pi/_script/illustrate-usage/schedule.sh [--remove]`: daily cron line `# illustrate-usage` with absolute python, script and oas paths, log in `~/.cache/oas/illustrate-usage.log`, flock.
- K4 docs: route line in `illustrate-context.md`, kits README row, `kinds.md` row "Usage heatmap", `cmd-family/illustrate.yml` (keywords, refs), `_references/illustrate/intention.md` [U1]-[U4], `oas-use.md` rows for `oas skills`.

## File structure
| repo | create | change | delete |
|---|---|---|---|
| oas | `src/uses/{detect,jsonl,ledger,readers,catalog,report,collect}.ts`, `src/cli/skills.ts`, `src/cli/help-usage.ts`, `src/shared/fingerprint.ts`, `test/uses/*.test.ts` | `bin/oas`, `src/stats/extract/{claude,pi,common}.ts`, `src/stats/rowcache.ts`, `src/adapters/pi-digest.ts`, `src/dash/copy.ts`, `AGENTS.md`, `CHANGELOG.md`, `README.md` | RT2 list |
| cli-agent-cmd | K1-K3 files + `test_usage_heatmap.py`, `test_build.py` beside them | K4 list | - |

## Refactor plan
| file | lines at base | action |
|---|---|---|
| `bin/oas` | 1,379 | move the `stats` / `usage` / `dash` help block to `src/cli/help-usage.ts`, then add the `skills` dispatch; result must be under 1,379 |
| other touched files | under 1,000 | none; `readers.ts` splits into `readers-jsonl.ts` + `readers-db.ts` when it passes 400 lines |

## Review Focus
1. A real use is missed (false "never used") → per-harness fixtures from real records, codex JavaScript in all 3 quote styles, agy MCP wrapper.
2. A mention is counted as a use → noise fixtures: system skill list, tool output, AGENTS.md text, backticked emoji, sub-agent brief.
3. The ledger loses or repeats uses → half-written line, resumed file keeps cwd, deleted transcript, second run.
4. Item identity: former names, same name as cmd and skill, deep `SKILL.md`.
5. An offline machine or short history makes "never used" look certain → warning on the "Least used" view.

## UI plan
- Main focus: which items to keep or remove. The page opens on the heatmap; "Least used" is one click away and carries the evidence warning at the top.
- Layout: header (title, window, filters: Commands / Skills, harness, machine, search) → evidence strip → view. Because filters act on every view.
- Heatmap: rows = items, most sessions first; columns = days; 1-hue scale with a legend; row click opens the drawer with each session: harness, machine, session id + copy, project, day, how, thread link. "By harness": item × harness. "Least used": Never used / Used once or twice / New / Age unknown (hidden when empty), with added date, family, last use, copy-names button.
- States: no match, no data, machine offline, session without thread. Keyboard: buttons, visible focus, Esc closes the drawer. `prefers-reduced-motion`. 390 px: the grid scrolls inside its frame with a sticky name column.
- Style: oas dashboard tokens (`src/dash/page.html` `:root`, light + dark).
- Copy guard: test fails when the page holds "spec", "ledger", "payload", "JSON" or a file path in visible text.

## Tasks
| # | who | files | command → expected |
|---|---|---|---|
| 1 RED | agent A | `test/uses/{detect,ledger,readers,catalog,report,collect,cli,stats-meaning}.test.ts` (catalog: shallow clone + full clone, shallow only → undated) | `bun test test/uses` → fails on missing modules only; commit |
| 2 GREEN | agent B (not A) | oas file table | `bun test test/uses` 0 fail; `bun test` no new failure vs base; `bunx tsc --noEmit` clean; `wc -l bin/oas` < 1379 |
| 3 RED | agent C | `test_usage_heatmap.py`, `test_build.py` | `python3 -m unittest` → fails on missing modules only; commit |
| 4 GREEN | agent D (not C) | K1-K3 | `python3 -m unittest` 0 fail |
| 5 docs | lead | K4 | the repo's own checks pass |
| 6 cross-check | agent E, who writes its own counter from B5 and does not read `detect.ts` | main4 stores, fixed `--since` / `--until` | set of (item, session) compared; every difference listed with its cause; a cause that is a missed use = back to 1 |
| 7 @V, PRs, merge, tests on main | lead | both repos | @V APPROVE quoted below |
| 8 deploy | lead | see Deploy | sha + live run |

## Deploy
1. `scripts/install.sh` into `~/.oas` on main4, main2, pad1 (usage plan Task 5a/5b lines) → `~/.oas/bin/oas --version` = origin/main sha. main4 shared checkout (`~/.local/bin/oas`): `git pull --ff-only`.
2. main4 hosts block: `ops/deploy/oas-hosts-config.sh` with peers bhd-main2 + bhd-pad1.
3. First run per machine by hand (`oas skills --local-only`), because the first read is long and the ssh limit is 300 s. Budget after that: under 60 s.
4. cli-agent-cmd: after merge `git pull --ff-only` in the live checkout `/data/c4t/dev/bhd/cli-agent-cmd` (its dirty files are not in this change); main2 and pad1 by the repo's normal sync.
5. K2 run → `probe-serve.sh register cmd-pallet /cmd-pallet/cmd-skill-usage …` → board upsert → HTTP 200 → screenshots 1320 and 390 px read.
6. K3 on main4, then A6: install the line with a time a few minutes ahead, read the log, set the daily time.

## Acceptance
- A1 [U1] `oas skills` lists cmds and skills with sessions, uses, last use, with 3 machines live.
- A2 [U3] never / rare / new lists for 45 days; new items are not called "never used"; the evidence gap is stated.
- A3 [U2] page on the tailnet with HTTP 200 and on the board; `illustrate-context` routes to it.
- A4 [U4] the drawer names session id + harness + machine; 3 random rows match the raw transcript.
- A6 one run started by cron itself (not by hand) finishes with 3 machines live and a newer page time.
- A5 two runs with the same fixed `--since` / `--until` give the same items and rows.

## Failure modes
| failure | detected by | rescue | test |
|---|---|---|---|
| transcript deleted before the daily run | `oldest` per source | ledger + daily job | deleted-transcript test |
| noise counted as use | task 6 | D7, D8 | noise fixtures |
| real use missed | task 6 | D1-D3 | real-shape fixtures |
| short evidence or offline machine | warning on the page | history backfill | report + build tests |
| remote runs an old oas or times out | host offline with error | Deploy 1, 3 | fleet offline test |
| two runs write together | busy_timeout, INSERT OR IGNORE | - | parallel add test |
| page build fails | non-zero exit, old page kept | job log | build fail test |

## Non-goals
- Removing or merging any cmd or skill: the user decides from the page.
- `_references/*` files as separate items. pi slash commands without the emoji (pi expands them without a marker).

## Root-cause & verify gate
gate §3 (new code): no copy (ledger above, RT1, RT2), no god file (Refactor plan), 1 verify round = Task 7.

## Rollback
- Revert commit on main in each repo, rerun install.sh; `schedule.sh --remove`; `probe-serve.sh unregister /cmd-pallet/cmd-skill-usage`. The ledger file is additive and can stay.

## Signoff
- @V plan rev 1 (`e0b4890`): REJECT (agent a0f59a321b4c19f52, 11 blocking + 8 non-blocking) → rev 2 answers all 19.
- @V plan rev 2 (`b87b3a1`): REJECT (same agent; 1 blocking: skill age from a shallow clone; N1-N6) → rev 3 fixes all 7.
