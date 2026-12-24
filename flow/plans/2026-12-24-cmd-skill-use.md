# `oas skills` + usage heatmap Implementation Plan (rev 5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- Method: `superpower-writing-plans` (spb family; Overrides 5, 13, 14) with the `_single-authority` gate.
- Ask: Slack #bhd-notes thread `1798112018.298829` (BN-141, parent title "Skill cmd cleanup").
- Worktree · Branch · Base: `/data/c4t/dev/worktrees/oas-skills` · `feat/oas-skills` · c5cf638. Second repo: `/data/c4t/dev/worktrees/cli-agent-cmd-usage-heatmap` · `feat/illustrate-usage-heatmap` · 2a3c8dd.

**Goal:** show which cmd-pallet commands and skills were used in the last 45 days, by which session, harness and machine, and which were used least or never.

**Architecture:** `oas skills` reads every session store on a machine, keeps each use in a small local ledger (transcripts are deleted after about 30 days), pulls the other machines over the existing ssh runner, and joins the uses with the catalog of cmds and skills. A generic illustrate kit turns that report into one self-contained heatmap page. A daily job refreshes ledger and page.

**Tech Stack:** Bun + TypeScript + bun:sqlite (`oas`); Python 3 stdlib + vanilla JS (kit); systemd user timer (A3.10); the shared probe server.

**Spec:** `flow/intentions/2026-12-24-cmd-skill-use.md` (user words) + `src/uses/types.ts` (frozen shapes).

## Global Constraints
- Window default = the last 45 days [U3]. Days are UTC.
- Metadata only: no prompt text, title or secret in ledger, report or page.
- No new package dependency. One reader never stops the run: a bad store is a `failed` source.
- A page or report never says "never used" when age or evidence is missing [U3].
- Files under 1,000 lines; `bin/oas` ends below 1,379.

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

## Retire items (binding rule `_single-authority` §1; serves [U1])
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

## Contract [U1][U3][U4] (types frozen in `src/uses/types.ts`)
**detect.ts** (pure)
- D0 names, `normalizeName`: trim, drop a leading `/`; `pi:<n>` → cmd; `cmd-pallet/<n>` → cmd; `skill/<n>` → skill; bare → `any`. After that: any segment (split on `/` or `:`) that starts with `_` → null; `a/b` → last segment `b`; `a:b` (plugin skill, nested cmd) → kept whole, so it shows under `unlisted`. Example: `pi:spb-plan` → cmd `spb-plan`; `skill/abw` → skill `abw`; `pi:_references:plan:x` → null; `omo-skills/verifier-loop` → any `verifier-loop`; `superpowers:writing-plans` stays `superpowers:writing-plans`.
- D0 markers, `detectInjected`: `<auto-injected-cmd-pallet-content: NAME>` where the next line is `<location> PATH (match: …)` → one typed ref per marker, NAME through `normalizeName`; kind = skill when PATH ends `SKILL.md`, else cmd. The later `<location> … (READ by …)` lines of the block and the closing `<…: NAME/>` tag are not uses.
- `detectToolUse(toolName: string, input: unknown): UseRef[]` · `detectInjected(text): UseRef[]` · `detectTyped(text): UseRef[]` · `normalizeName(raw): { kind: RefKind; name: string } | null`.
- D1 by name → called: `Skill{skill}`, `skill_view{name}`, any tool whose name ends `cmd_get{name}`, any that ends `cmd_palette{subaction: "read"|"run", name}`. `cmd_list`, `cmd_search`, `cmd_palette` list / help → nothing. `call_mcp_tool{ToolName, Arguments}` (agy) and `tool_call{name, arguments}` / `tool_call{calls[]}` (hermes) are unwrapped first (arguments and `calls` may be JSON strings).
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
- D8 typed text, same forms as the inject hook (`vendor-omo helpers/common/cmd_pallet_inject/detect.py`, exact forms only, no phrases): `<command-name>/x</command-name>`, `:cmd-pallet-x:`, `:cli-skill-x:`, `cmd-pallet/x`, `skill/x`, a leading `/x` at line start. `:cmd-pallet-x:`, `:cli-skill-x:`, `cmd-pallet/x`, `skill/x` give `loose: true`; every other form in D0-D8 gives `loose: false`. Kind of the typed forms: `:cmd-pallet-x:`, `cmd-pallet/x` → cmd; `<command-name>`, leading `/x` → any (`/pi:x` → cmd); `:cli-skill-x:`, `skill/x` → skill (skills match by slug and unique suffix too, never a cmd). `<command-name>` and leading `/x` skip the harness built-ins, checked on the raw text before `pi:` is removed, so `/pi:help` still counts (`BUILTIN_SLASH` in detect.ts: help, clear, compact, model, status, config, init, exit, quit, resume, context, cost, usage, login, logout, mcp, memory, agents, hooks, permissions, plugin, plan, branch, rewind, fast, effort, review, doctor, export, ide, theme, vim, bug, feedback, tasks, skills, reload-plugins, new, fork). Not in fenced code, not wrapped in backticks. The block `[slack-context v1 … [end slack-context]` is removed; with `[current message` in the text only the part after it counts. Texts that start with `# AGENTS.md instructions`, `<environment_context`, `<user_instructions`, `<system-reminder` or `<task-notification` do not count.

**ledger.ts** `openUseLedger(path?): UseLedger` — bun:sqlite, default `~/.local/share/oas/uses.sqlite`, dir 0700, file 0600, WAL, busy_timeout 10 s. `add(events)` = INSERT OR IGNORE on (agent, alias, session, ts, kind, name, how). `commitFile(path, state, events)` stores the read position and the events in ONE transaction. `fileState(path)` returns null when its rules version is not `USES_RULES_VERSION`; the file is then read from 0 and `commitFile` replaces all events of that file. Events keep their file path; events of a deleted transcript stay. DB stores: same rule per store, for sessions that still exist in the DB. `events(since, until)` · `oldest(agent, alias)` · `noteOldest(agent, alias, iso)` · `close()`.

**jsonl.ts** `readNewLines(file, state, needles, onRecord): FileState` — state = `{ size, offset, head, tail, sessionId, cwd }` (head / tail = sha1 of the first 4096 bytes and of the 4096 bytes before offset; same rule as usage plan A1.3). Stops at the last full line; an unfinished last line waits for the next run. Head or tail differs → read from 0. Only lines that hold a needle are parsed; `api-request-blob` lines are skipped.

**readers.ts** as Family design. Files with mtime before `since` are not read, but their oldest mtime counts for `oldest`. Record without a timestamp (grok) → `created_at` of `summary.json` beside it, else file mtime; the first value is stored and reused. claude also reads `history.jsonl` next to each store (one per real path) for sessions without a transcript file: `display` → `detectTyped`, plus a leading `/name`. `oldest`: replaced by A3.1.

**catalog.ts** `loadCatalog(opts?: { home?: string }): CatalogEntry[]` — cmds = top-level `*.md` of `~/.pi/agent/prompts` not starting with `_`; skills = B7. Hermes profile skills, plugin skills and pi package skills are not in the catalog; their uses show under `unlisted`. Family = the `cmd-family/*.yml` that lists the cmd. `addedAt` + `formerNames` from one `git log -M --diff-filter=AR --name-status` per repo: earliest add of that name in any dir; rename pairs with a different name are followed back. History source of an item = the repo of its real path when that repo is not shallow; else the first non-shallow repo `~/Documents/Projects/bhd/<repo name of its origin URL>` with the same origin; else none → `addedAt: null` → status `undated`, never `never`.

**report.ts** `buildSkillsReport({ payloads, offline, catalog, window, generatedAt, kind? }): SkillsReport` (pure). `any` → the kind that has the name; both → skill for called / read, cmd for typed; none → unlisted. A former name counts for the current item. A name with `loose: true` that is not in the catalog is tried like the inject hook does: without the suffix `-pi`, with `-context`, by slug (`_`, `.`, `__` = `-`), then by a unique slug suffix. `loose: false` → exact or former name only, else `unlisted`.

**collect.ts** `collectLocalUses(home, host, window, opts?): UsesPayload` · `collectFleetUses(config, home, window, opts?): Promise<{ payloads, offline }>`, remote args `skills --local-only --format events --since X --until Y`. Every good remote payload is saved to `~/.cache/oas/uses/<host>.json` (0600). A machine that does not answer → its saved payload is used, host state `stale` + savedAt; no saved payload → `offline`.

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
- K2 `cmds/pi/_script/illustrate-usage/build.py`: `[--in report.json] [--since 45d] [--out DIR] [--oas PATH]`. Mapping SkillsReport → spec: item id `<kind>:<name>`; record per `rows[]`; `harness` = agent, `machine` = host; `link` = `https://dy-swarm.slack.com/archives/<channel>/p<ts without dot>` when `thread` is set; `gap` = source `oldest` later than window start; `warnings` = stale and offline hosts + failed sources. Default oas = `~/.oas/bin/oas`, default out = `/data/apps/cmd-pallet/cmd-skill-usage/`. oas failure, invalid JSON or 0 rows → non-zero exit, old page kept; write = temp + rename.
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

### Task 1: RED for the reader [U1][U3][U4]
Agent A. **Files:** `test/uses/{detect,ledger,readers,catalog,report,collect,cli,stats-meaning}.test.ts`, `test/uses/fixtures.ts`. **Consumes:** the Contract above + `src/uses/types.ts`. Tests use temp dirs only.
- [ ] Step 1: write the tests (name → assertion):
  - detect [U1]: `pi:spb-plan Skill call` → `[{cmd, spb-plan, called}]`; `skill_view` → `any`; `agy call_mcp_tool cmd_get`; `hermes tool_call calls[] JSON string`; `cmd_palette list` → `[]`; codex `exec` with `cmd:"…"`, `cmd:'…'`, `` cmd:`…` ``, `{cmd}` shorthand each → read; `cat skills/{a,b}/SKILL.md` → 2 reads; `P=~/.pi/agent/prompts; cat $P/x.md`; `cd ~/.pi/agent/prompts && cat x.md`; `rg foo …/x.md`, `ls`, `git add` → `[]`; `sed -i` → edit; `skills/debugging/references/y/SKILL.md` → `debugging`; `prompts/_agent/verifier.md` → `[]`; 11 files in one call → all `scan`; 10 → all `read`.
  - markers + typed [U1]: hook block with a second READ location → exactly 1 ref; `skill/abw` marker → skill; every D8 form; backticked, fenced, slack-context and AGENTS.md text → `[]`.
  - ledger [U3]: add twice → 1 row; events stay after the transcript file is deleted; half-written last line is read once complete; appended file keeps `cwd`; changed head → read from 0; other rules version → old events of that file replaced; file mode 0600; 2 processes add at once → all rows.
  - readers [U4]: one fixture per harness of B5 → exact `agent, alias, sessionId, ts, project, kind, name, how`; noise records per harness → 0 events; history entry of a session without transcript → typed, with transcript → not added; broken DB → `failed`, no throw; grok ts from `summary.json`; `oldest` from a skipped old file; `discoverStores` finds `.codex-omni-luna`.
  - catalog [U3]: rename → `formerNames`; moved dir keeps first add date; shallow clone + full clone with the same origin → date of the full one; shallow only → null; `LEGACY` → legacy; pi-only skill listed.
  - report [U3][U4]: 0 / 2 / 3 sessions → never / rare / used; added in the window → new; no date → undated; same-minute marker + emoji → 1 use + duplicate 1; read + edit → maintenance; mirrored session on 2 hosts → 1; former name resolves; `:cmd-pallet-illustrate:` → `illustrate-context`; `/compact` and `/help` → no use of `ralph-ralph-session-compact` or `help`; a by-name call `compact` → unlisted; `any` in both catalogs; unknown → unlisted; rows hold session, agent, host, thread, day.
  - collect [U1]: remote args exact; remote error with saved payload → `stale`; without → `offline`; old oas text → same.
  - cli [U1][U3]: default 45 days; `--status never`; unknown flag → exit 2 + the name; a prompt string and a secret of the fixture appear in no format.
  - stats-meaning (RT1): as in the Test ledger.
- [ ] Step 2: `bun test test/uses` → fails, each because a module or export does not exist (stats-meaning: wrong value).
- [ ] Step 3: commit `test(uses): RED for oas skills`.

### Task 2: GREEN for the reader [U1][U3][U4]
Agent B (not A). **Files:** oas row of File structure. **Produces:** `oas skills` + `SkillsReport` JSON.
- [ ] Step 1: `refactor:` commits first: `src/cli/help-usage.ts`, `src/shared/fingerprint.ts`.
- [ ] Step 2: implement the Contract; no test edits (a wrong test goes back to agent A).
- [ ] Step 3: RT1, RT2, docs (AGENTS.md, README, CHANGELOG).
- [ ] Step 4: `bun test test/uses` → 0 fail; `bun test` → no failure that base c5cf638 does not have; `bunx tsc --noEmit` → no output; `wc -l bin/oas` → below 1379; RT checks.
- [ ] Step 5: commit `feat(uses): oas skills`.

### Task 3: RED for the page [U2][U3][U4]
Agent C. **Files:** `cmds/pi/_script/illustrate-kits/test_usage_heatmap.py`, `cmds/pi/_script/illustrate-usage/test_build.py`. **Consumes:** page data format + `SkillsReport`.
- [ ] Step 1: tests: kit writes 1 file with no external URL; `</script>` in a name is inert; unknown item id → exit 2; the embedded data round-trips; copy guard; labels of all statuses present; builder: mapping of item id, harness, machine, link, gap, warnings (stale + offline + failed); missing oas, bad JSON, 0 rows → non-zero and old page unchanged; `schedule.sh` twice → 1 cron line, `--remove` → 0, other lines kept (fake `crontab` on PATH).
- [ ] Step 2: `python3 -m unittest discover -s <dir>` → fails because the modules do not exist. Step 3: commit.

### Task 4: GREEN for the page [U2][U3][U4]
Agent D (not C). **Files:** K1-K3.
- [ ] Step 1: implement K1-K3 per UI plan. Step 2: same command → 0 fail. Step 3: screenshots of the example page at 1320 and 390 px, light and dark, are read and fixed. Step 4: commit.

### Task 5: Route and docs [U2]
Lead. **Files:** K4.
- [ ] Step 1: edit K4 files. Step 2: the repo's own checks pass. Step 3: commit.

### Task 6: Independent cross-check [U3]
Agent E writes its own counter from B5 and does not read `src/uses`.
- [ ] Step 1: main4 stores, one fixed `--since` / `--until`; compare the (item, session) sets.
- [ ] Step 2: every difference listed with its cause. A missed or false use → test added in Task 1 style, fix, `USES_RULES_VERSION` bump, run again.

### Task 7: Review, merge
Lead. - [ ] @V on both branches → APPROVE quoted in Signoff → PRs → merge → tests on main.

### Task 8: Deploy and live proof [U1][U2][U3][U4]
Lead. - [ ] Deploy steps 1-6 → Acceptance A1-A6.

## Cases
- C1 normal [U2][U4]: Given `spb-plan` was used in 3 sessions, when I click its row, then I see 3 lines with harness, machine and session id.
- C2 costly edge [U3]: Given a cmd was typed only on 2026-11-20 and its transcript is deleted, then it is "Used once or twice", not "Never used".
- C3 negative [U3]: Given a skill was added 5 days ago and has no use, then it is "New", not "Never used".
- C4 negative [U1]: Given a session only lists all skills in its system prompt, then no use is counted.

## DoD
Done = A1-A6 observed on the deployed page and CLI, C1-C4 shown on real items where one exists (else by test), RT1 + RT2 checks pass, @V APPROVE on the merged commits.

## Deploy [U1][U2]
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

## Failure modes (all protect [U3] or [U4])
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
- @V plan rev 3 (`01fc2d7`): REJECT (agent abf6a1af7b8686afe; 3 blocking: name and marker rules, rules version, plan shape; 6 non-blocking) → rev 4 fixes 3 + 5. The 6th (RT1 and RT2 are visible changes): both follow the binding single-authority rule and are reported to the user.
- @V plan rev 4 (`b75e56d`): REJECT (same agent; 1 blocking: loose name match for built-in slash commands; 2 non-blocking) → rev 5 fixes all 3.
- @V plan rev 5 (`55b0ac8`): APPROVE (agent abf6a1af7b8686afe): "APPROVE: plan rev 5 (`55b0ac8`) is good to build." It covers the two lines added after it (kind of typed forms; built-ins checked before `pi:`).
- @V Amendment A1 (`020044c`): APPROVE (agent abf6a1af7b8686afe).
- @V Amendment A2 (`157be54`): REJECT, A2.6 only (agent abf6a1af7b8686afe) → A2.6 by uuid for claude only; its 3 non-blocking points are in A2.3, A2.6b and K4.
- @V Amendment A2 rev 2 (`227b834`): APPROVE (agent abf6a1af7b8686afe); its 3 wording points are applied in `c246005`.
- @V work, page (`1333fc5`): APPROVE (agent a8d90055afa8ac1e6), 6 non-blocking → A3.5-A3.10.
- @V work, reader (`7f88e9a`): REJECT (agent af317e7b0a483b8b0; B1 evidence date, B2 narrow cache) → A3.1-A3.4.
- @V Amendment A3 (`426d31f`): REJECT (same agent; C1 old transcript group, C2 stored dates, C3 cache window) → A3 rev 2: A3.1, A3.1c, A3.2; its 2 non-blocking points → A3.5, A3.2b.
- @V Amendment A3 rev 2 (`94168df`): APPROVE (same agent); its N2 and N3 are in A3.1c and A3.2, N4 is a RED case (hole of 7 days joins, 8 days cuts).
- @V Amendment A4 (`ff67271`): REJECT (agent af317e7b0a483b8b0; F1 pi store on the network disk, F2 autofs) → A4 rev 2: A4.4, A4.1.
- @V Amendment A4 rev 2 (`6a4be78`): APPROVE (same agent); its N1 (the mount check runs before any `stat` or `realpath` of a store path; a linked pi store is listed as failed, no fallback to another pi folder) is a RED case.
- @V work, A4 (`40984c9`): APPROVE (agent af317e7b0a483b8b0): "APPROVE A4 as built (`40984c9`): no blocking finding." Known limit: the skill catalog is not guarded; the fleet pull (`--format events`) does not load it.
- @V final, whole request [U1]-[U4] (agent af317e7b0a483b8b0): "APPROVE BN-141 [U1]-[U4] from the live state. No blocking finding." oas `d2aafef`, cli-agent-cmd `f1b2545`, 2026-12-24. Timer run 19:50:00-19:50:11 UTC, exit 0, 3 machines. The stale pad1 checkout of cli-agent-cmd was updated after it. Open: the pi history of bhd-main2 is on a network disk and not read.
- @V work, page after A3 (`8b9a323`): APPROVE (agent a8d90055afa8ac1e6): "APPROVE `8b9a323` for merge (page and routing). No blocking finding."
- @V work, reader after A3 (`2f42595`): APPROVE (agent af317e7b0a483b8b0): "APPROVE the reader at `2f42595`: no blocking finding." Known limits from it: a peer that is offline for longer than the window keeps its old evidence date (its warning still shows); the first run on a machine uses the default window.

## Amendment A1 (gaps found while writing RED `babe196`; all protect [U3])
- A1.1 grok `use_tool{tool_name, tool_input}` is unwrapped like the other wrappers (D1); `search_replace` is a write tool (D2).
- A1.2 opencode `skill{name}` is a by-name call (D1).
- A1.3 `<command-name>x` and a leading `/x` without `pi:` give kind `any`, so a typed `/<skill-name>` counts for the skill; when both catalogs have the name, typed → cmd (unchanged report rule).
- A1.4 claude `attachment` of type `queued_command` (a prompt sent while the agent works) is typed text (B5 claude row) only when `attachment.isMeta` is not set and the record is not `isSidechain`; same D8 exclusions.
- RED for A1.1-A1.4 by agent A before GREEN.

## Amendment A2 (result of Task 6, live run on main4; all protect [U3] and [U4])
Comparison of (harness, session, item) for 2026-11-09 … 2026-12-24, `oas` at `4ea87ea` against the independent counter: both 5,187, only counter 925, only `oas` 281.

| # | cause | size | decision |
|---|---|---|---|
| M1 | read in a shell loop `for s in a b c; do cat …/$s/SKILL.md; done` (codex, claude) | about 860 missed | A2.1 |
| M2 | agy reads `~/.gemini/agy-cmd-skills/<name>/SKILL.md`, a generated copy of a cmd | 29 missed | A2.2 |
| M3 | typed prompt in `history.jsonl` of a session that has a transcript without it | 4 missed | A2.3 |
| M4 | `ssh HOST 'cat …/x.md'` | 4 missed | A2.4 |
| F1 | codex sub-agent rollout starts with a copy of the parent thread | about 127 false | A2.5 |
| F2 | forked claude session starts with copies of the old records | 31 false | A2.6 |
| W | use after 12:00 UTC, outside the counter window | 25 | no change |
| K1 | skill read from a project copy or from the repo checkout (counter wants a home path) | about 60 | no change: it is the same item (D2) |
| K2 | `skill_view` that answered "Ambiguous skill name" | 11 | no change: the agent asked for the item |
| K4 | codex reads through a JavaScript `.map` over a list of paths, or `remote_desktop_commander_start_process` | a few | no change: not a literal path, or not a D3 shell tool |
| K3 | read of an item the same session edited; loose name in a quoted plan | rest | no change: D6, D8 |

- A2.1 (D3) `for V in W…; do BODY; done`: BODY is read once per word, words after substitution and brace expansion. A word with `$(`, a backtick, `*` or an unknown variable is skipped. Limits: 50 words per loop, 200 body runs per command. D4 (more than SCAN_LIMIT items in one tool call → `scan`) applies after that. Works with newlines instead of `;`, with an assignment in BODY (`p=…/$s/SKILL.md; head -9 "$p"`), in `[ -f $f ] && sed -n …`, and for a nested name (`planning/references/x` → `planning`).
- A2.2 (D2) `.gemini/agy-cmd-skills/<name>/SKILL.md` → cmd `<name>`. `.claude*/commands/pi/<name>.md` and `.codex*/prompts/<name>.md` → cmd `<name>`.
- A2.3 (readers) `history.jsonl` rows are looked at for every session. The rule is applied in `events()`, so read order does not matter: a history row is dropped when the ledger has a typed use of the same name in that session from another file.
- A2.4 (D3) `ssh [options] HOST COMMAND…` → COMMAND is read like `bash -c`.
- A2.5 (codex reader) first line has `payload.subagent_history_start_ordinal` = N → records with `ordinal` < N are copies and do not count.
- A2.6 (claude only) the reader stores the record `uuid` with each event (`events.uuid`, null for every other harness); `files` gets `born` (file birth time at the first commit). `events()`: claude events with the same uuid, kind, name and how in more than one session are one record copied by a fork; the session whose file was born first keeps it (tie or no birth time → smallest session id). Two sessions with the same time and different uuids both stay. A null uuid is never merged. The uuid is not in any output.
- A2.6b `openUseLedger` adds the missing columns to a ledger with the old schema (`ALTER TABLE … ADD COLUMN`).
- A2.7 `BUILTIN_SLASH` also holds `goal` and `loop`. `USES_RULES_VERSION` → `uses-2`.
- A2.8 test only: a file with the same size and mtime is not opened again (`4ea87ea`).
- RED by agent A, GREEN by agent B, then the same comparison again: every remaining difference must be in W or K1-K4, else this step repeats.

## Task 6 result (main4, `9baa996`, window 2026-11-09T00:00Z … 2026-12-24T12:00Z)
Both 6,045 (was 5,187); only counter 67; only `oas` 122. No item with status `never` has a use in the counter.

| remaining difference | pairs | cause |
|---|---|---|
| only counter | 40 | K3: the session edited the item (D6) |
| only counter | 4 | D4: more than 10 items in one call |
| only counter | 12 | K4: codex helper function, template variable or remote command tool |
| only counter | 4 | K4: relative path without a `cd` (session cwd is not used), `../../x.md` |
| only counter | 2 | a copy in `pi-plugins/profile/prompts`, not a D2 folder |
| only counter | 2 | a test run of `./bin/cmd-pallet.js`; an emoji inside quoted Slack history (D8) |
| only counter / only `oas` | 3 / 4 | K5: fork copy counted once by both, owner session chosen differently |
| only `oas` | 72 | K1 |
| only `oas` | 11 | K2 |
| only `oas` | 35 | K3 loose name in a quoted plan or relay text, former names, read + scan in one session |

Item status differs for 40 of 718 items: 7 of them `used` or `rare` against one class lower or higher by D6, 11 `new` by D6, the rest one more use found by K1 or K2.

## Amendment A3 (result of @V on the work; all protect [U3] and [U4])
Reader:
- A3.1 [B1, C1] `UseSource.oldest` = start of proven evidence. Claude `history.jsonl` (typed prompts only) never feeds it. For claude: the ledger keeps the days on which a store had a transcript (day of the first record and day of the mtime of every transcript file seen, opened or skipped, independent of the needles; table `days(agent, alias, day)`; days stay after the file is deleted). `oldest` = first day of the last run of such days in which no two neighbours are more than 7 days apart; null without a day. Other harnesses: unchanged (oldest record, no hole rule), because they do not delete transcripts.
- A3.1b New field `UseSource.typedOldest: string | null` = oldest history entry (claude only, else null). It is in the events payload and in the report; text output shows it as "typed prompts since …".
- A3.1c [C2] when the rules version of the ledger changes, the stored `oldest` dates are emptied and noted again in the same run (days stay). The ledger keeps its rules version in one row; a missing row = changed.
- A3.2 [B2, C3] peers are always pulled with `--since` = the earlier of the asked `since` and now − 45 days and `--until` = now; the window filter is applied locally, also to a saved payload, and `sources[].events` is counted again after it. Every good pull is saved. A saved payload whose `window.since` is later than the asked `since`: each of its sources gets `oldest` = the later of its own `oldest` and that `window.since` (same for `typedOldest`). `ReportHost.savedAt` of a stale host = `window.until` of the saved payload; the warning text says "its records end at …".
- A3.2b A `read` of a cmd path whose name is only a skill in the catalog counts for the skill (agy generated copies); typed forms keep their rule.
- A3.3 Room bot text (`You are X, a bot in the room "…" in OpenMausBot`) has no typed use: the whole room history is replayed in each message. Personal bots keep the rule of `sent()`.
- A3.4 grok: `oldest` = oldest `created_at` of the `summary.json` files (else file mtime).
- `USES_RULES_VERSION` → `uses-3`.

Page (kit input + builder):
- A3.5 evidence: one entry per harness and machine = the earliest `oldest` of its sources; sources without any record are left out and counted in one text ("54 stores hold no record"). New optional field `evidence[].note` ("typed prompts since 2026-07-24", from the earliest `typedOldest`). `gap`: `oldest` later than the window start; for claude also when any of its profiles with records starts later than the window start, and the note then names the latest start. The label has no profile name.
- A3.6 new optional top field `"others": [{"name": "bd", "count": 136}]` from `report.unlisted` (all names, most sessions first). The page shows one line: "123 other names were used but are not in this list (removed, private or built-in)" and opens the names with their session count.
- A3.7 "Least used" with a harness or machine filter: an item without a use in the filter but with a use elsewhere goes to the group "Not used with this choice", never to Never used / New. Without a filter nothing changes.
- A3.8 records carry `"profile": "<alias>"` (optional); the drawer shows it beside harness and machine. Rows stay one per item, session, day.
- A3.9 the page names the machines it counts ("Machines: bhd-main4, …").
- A3.10 [K3 changed] daily job = systemd user timer, not cron: agent sessions on main4 run with `NoNewPrivs`, so `crontab` (setgid) fails there, and the other jobs of this host are user timers. `schedule.sh [--remove]` (executable) writes `~/.config/systemd/user/illustrate-usage.service` (oneshot, absolute python + build.py + `--oas`, `Nice=10`, `TimeoutStartSec=30min`) and `.timer` (`OnCalendar=*-*-* 06:17:00`, `Persistent=true`), then `systemctl --user daemon-reload` and `enable --now illustrate-usage.timer`. Twice = same files, one timer; `--remove` disables it and deletes both files; no other unit is touched; `systemctl` failure → non-zero exit. Tests use a fake `systemctl` on PATH and a temp `XDG_CONFIG_HOME`. A6 reads "started by the timer itself": `systemctl --user start` does not count; set a time a few minutes ahead with a drop-in, read the journal, delete the drop-in.

No change, with reason:
- `$(cat …/SKILL.md)` and `rtk read …/SKILL.md`: 0 of 1,566 matching tool-call lines in the 250 newest claude `clipwx` sessions.
- 40 events of `/tmp` projects: an agent there still loaded the item.
- `superpowers.<name>` and names not in the catalog: listed under A3.6.
- `~/.grok-dev-*` and Paperclip provider stores: test and bot stores outside B5.

Details fixed after RED (`49ea2d7`, `d0bd0a82`):
- A null `oldest` stays null in the clamp of A3.2. `collectFleetUses` takes `now` for tests. The mtime + first-record rule stays: a file proves only its first and last day.
- Page data: optional top fields `"machines": ["bhd-main4"]` (all hosts of the report that are live or stale) and `"evidenceNote": "54 stores hold no record"`. A claude profile with typed history only counts as "no record"; a store that failed is shown as failed and is not counted there.
- `schedule.sh --remove` with nothing installed → exit 0. The timer has `[Install] WantedBy=timers.target`. `--remove` disables before it deletes.
- Warning of a stale machine: "<host> did not answer: its records end at <savedAt, minutes>".

RED for A3.1-A3.4 by agent A, for A3.5-A3.10 by agent C; GREEN by B and D.

## Amendment A4 (deploy step 3 on main2; protects [U3] and [U4])
Evidence: the first scan on main2 waited more than 25 minutes in `rpc_wait_bit_killable`. It read 5.9 GB of local stores in about 5 minutes, then nothing more. Two causes. (1) The pi store of main2 is `/data/c4t/agents/pi/sessions` on that NFS disk (25,887 files). (2) `resolveProject(cwd)` runs `realpath` and `git rev-parse` in the working dir of each session, and many of them are on the NFS disk of main4 (`/data/c4t`, `/data/worktrees`), which answered in 17-25 s per file. Same class as bhd-notes LSL-001.
- A4.1 `src/uses` gets the project of a session from `useProject(cwd)`. It makes no file-system call on or below a network mount: symlinks are followed one component at a time, and before each step the longest mount point of `/proc/self/mounts` is checked; types `nfs*`, `cifs`, `smb3`, `9p`, `fuse.sshfs`, `autofs` are network (an idle automount shows only `autofs`, and a file call would mount it); two entries with the same mount point: the later one wins. No readable mounts file → every path is local.
- A4.2 for a path on a network mount the name comes from the path only: `…/worktrees/<a>/<b>[/…]` → `<a>`; `…/worktrees/<a>` → `<a>`; else the last component. A local path keeps `resolveProject` (unchanged; `oas stats` and `oas usage` do not change).
- A4.4 `discoverStores` + readers: a store whose real path is on or below a network mount is not opened, listed or stat-ed. It is a source with `failed: "on a network disk, not read"`, `oldest: null`, so the page names it in its warnings. Claude `history.jsonl` and hermes profile folders follow the same rule. Reason to skip and not to read it from main4 on behalf of main2: read with the merged code on main4, the 20 files of this window hold 0 uses (117 tool calls, no cmd or skill file; 20 prompts, no name), and pi is not in daily use on main2. A new use there would be missed, and the warning says so.
- A4.3 memo per cwd. The mounts text and the file calls are parameters for tests.
- `USES_RULES_VERSION` stays `uses-3`: only the project label is concerned.
- Acceptance: the scan on main2 ends while the NFS disk is slow, with pi as its only failed source; a later run takes less than 60 s.
