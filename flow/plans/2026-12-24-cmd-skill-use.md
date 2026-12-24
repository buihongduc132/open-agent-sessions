# Plan: `oas skills` — which cmd / skill was used, when, by which session and harness + heatmap page

- Method: `superpower-writing-plans` (spb family), with the `_single-authority` ledger.
- Ask: Slack #bhd-notes thread `1798112018.298829` (parent title "Skill cmd cleanup").
- Worktrees: `/data/c4t/dev/worktrees/oas-skills` (`feat/oas-skills`, base c5cf638) · `/data/c4t/dev/worktrees/cli-agent-cmd-usage-heatmap` (`feat/illustrate-usage-heatmap`, base 2a3c8dd).

## User words (verbatim, 2026-12-24 18:36 ICT)
- [U1] "use oas. Or update it to be able to read cmd pallet , skill use."
- [U2] "Then make the :cmd-pallet-illustrate-context: to be able to shows heatmaps Of cmd skill being use."
- [U3] "Also cmd skill that having least or never been use in last 45 days."
- [U4] "The illustrations should also be able to tell which session, harness using them."

## Baseline (measured 2026-12-24)
- B1 `oas stats --metric skills` gives a count per session row, never a name + time + session. Claude counts only the `Skill` tool, codex / hermes / zcode / opencode return null, commands are not counted.
- B2 `scripts/skill-usage-heatmap.ts` reads pi sessions only (40 pi files on main4 in 45 days, against 15,729 claude files).
- B3 Transcripts do not last 45 days: Claude Code deletes them after about 30 days (main4 `clipwx` starts 2026-11-28, main2 `clipwx` 2026-12-22). `~/.claude/history.jsonl` (typed prompts + sessionId) goes back to 2026-07 and holds 210 cmd uses between 2026-11-09 and 2026-11-28.
- B4 27.7 GB of claude transcripts on main4. A prototype scan with a line pre-filter took 63 s.
- B5 Where a real use is recorded: claude `tool_use` (`Skill`, `mcp__*cmd*pallet__cmd_get`, `Read`, `Bash`), `attachment` with hook context, `<command-name>`; codex `response_item` `function_call` / `custom_tool_call` + `developer` message; agy `tool_calls[].{name,args}` + `SYSTEM_SDK` message; hermes `messages.tool_calls`; zcode `part.data` (`type: tool`); pi / grok / opencode tool calls. All other mentions (system prompt lists, tool output) are noise and never count.
- B6 `oas usage` (src/usage) already owns store discovery, ssh fleet pull, window parsing, Slack ledger links.

## Capability ledger
| capability (verb+object) | every existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| detect a skill use in a tool call | `src/stats/extract/claude.ts` (Skill tool), `src/stats/extract/pi.ts` via `src/skill-usage/parser.ts::extractSkillReads`, `src/stats/extract/grok.ts` | 3 | `src/uses/detect.ts::detectToolUse` | RT1 |
| report skill use as a heatmap | `scripts/skill-usage-heatmap.ts` (pi only) | 1 | `oas skills` + kit `usage_heatmap` | RT2 |
| discover stores / pull fleet / parse window / read Slack links | `src/usage/collect.ts`, `src/usage/window.ts`, `src/usage/attribute.ts::readLedgerLinks`, `src/stats/hosts.ts::defaultRunRemote` | 1 | same (imported, not copied) | - |
| count calls of the cmd-pallet CLI | `cmd-pallet/src/usage.ts` (per host-hour, no session) | 1 | same, untouched: it cannot answer [U4] | - |
- `src/skill-usage/` analyzer + fuzzy (text mentions for the pi curator) is a different capability and stays.

## Test ledger
| new test | old tests it overlaps | merge target | consolidate ticket |
|---|---|---|---|
| none — searched skills, skill-usage, detect in test/ (RT1 keeps the existing stats assertions unchanged) | none | none | none |

## Family table
| family | N seen | evidence |
|---|---|---|
| harness store reader | 8 | `src/usage/extract-*.ts`, B5 |

## Family design
- (a) unified set: list the records of one store since a time, turn each into `UseEvent[]`.
- (b) interface (`src/uses/readers.ts`):
```ts
export interface ReadCtx { alias: string; since: string; ledger: UseLedger }
export interface ReadResult { oldest: string | null; failed: string | null }
export type StoreReader = (root: string, ctx: ReadCtx) => ReadResult; // writes events into ctx.ledger; never throws
export const READERS: Record<string, StoreReader>; // claude codex antigravity pi grok hermes zcode opencode
```
- (c) variants: one function per harness. JSONL ones (claude, codex, antigravity, pi, grok) differ only in file list + `parseRecord(rec) -> {ts, sessionId?, cwd?, refs: UseRef[]}`; DB ones (hermes, zcode, opencode) differ only in SQL + row mapper.
- (d) common: `src/uses/detect.ts` (rules), `src/uses/jsonl.ts::readNewLines` (resume from byte offset, pre-filter before JSON.parse), `src/usage/extract-core.ts::withDb` pattern.
- (e) registration: member N+1 = 1 function + 1 `READERS` line.

## Contract (types frozen in `src/uses/types.ts`)
- `src/uses/detect.ts`
  - `detectToolUse(toolName: string, input: unknown): UseRef[]`
  - `detectInjected(text: string): UseRef[]` — `<auto-injected-cmd-pallet-content: X>` + its `<location>` (kind skill when the location ends `SKILL.md`, else cmd), how `typed`.
  - `detectTyped(text: string): UseRef[]` — user text only: `<command-name>/x</command-name>` and `:cmd-pallet-x:`; when the text holds `[current message`, only the part after it counts (Slack lanes paste old messages before it).
  - `normalizeName(raw: string): { kind: RefKind; name: string } | null` — strips `/`, `pi:`; `pi:` → cmd; bare → any; names that start with `_` or hold `:_` / `/` → null (references, not items).
- Rules D1-D7
  - D1 by-name tools: `Skill{skill}`, `skill_view{name}`, `*cmd_get{name}`, `*cmd_palette{subaction: read|run, name}` → called. `cmd_palette` list / help and `cmd_search` → nothing.
  - D2 file paths: `(.pi/agent/prompts | cli-agent-cmd/cmds/pi | .codex/prompts)/<name>.md` (top level only) → cmd; `…/skills/…/<name>/SKILL.md` → skill. Read tools → read; write tools (Edit, Write, MultiEdit, NotebookEdit, patch, apply_patch, write_file, skill_manage, replace_file_content, multi_replace_file_content, write_to_file) → edit.
  - D3 shell tools: split on `&&`, `||`, `;`, `|`, newline (raw and JSON-escaped); a segment counts only when its verb is cat, bat, head, tail, less, nl, awk or `sed -n`; `sed -i`, ls, rg, grep, git → nothing. `cmd-pallet read|get|run <name>` → called.
  - D4 one tool call with more than SCAN_LIMIT distinct items → every ref becomes `scan`.
  - D5 duplicates: same agent + session + item + how within 60 s = 1 use (hook marker + emoji in the same prompt; mirrored store on 2 hosts).
  - D6 maintenance: `read` of an item in a session that also has `edit` of that item → not counted.
  - D7 only the records listed in B5 are looked at; tool output, system prompt and sub-agent brief text never count.
- `src/uses/ledger.ts`: `openUseLedger(path?): UseLedger` — bun:sqlite, default `~/.local/share/oas/uses.sqlite`, dir 0700, file 0600, WAL + busy_timeout 10 s. Because B3: uses must outlive the transcripts. Methods `add(events)` (INSERT OR IGNORE on agent, alias, session, ts, kind, name, how), `fileState(path)` / `setFileState(path, {size, offset, head})`, `events(since, until)`, `oldest(agent, alias)`, `noteOldest(agent, alias, iso)`, `close()`.
- `src/uses/readers.ts`: as Family design. Claude also reads `<store>/../history.jsonl` (real path once) for sessions that have no transcript file (`display` → detectTyped + leading `/x`; `project`, `sessionId`, `timestamp` ms). Files with mtime before `since` are skipped. A file that grew is read from its stored offset when its head hash is unchanged, else from 0 (safe: add is idempotent).
- `src/uses/catalog.ts`: `loadCatalog(opts?: {home?: string}): CatalogEntry[]` — cmds: top-level `*.md` of `~/.pi/agent/prompts` not starting with `_`; skills: `~/.agents/skills/*/SKILL.md` (real path once). Family = the `cmd-family/*.yml` whose `entries[].cmd` holds the name. addedAt = one `git log --diff-filter=A --format=%aI --name-only` per repo (repo missing → null). A skill dir that is a symlink is dated in the repo of its target.
- `src/uses/report.ts`: `buildSkillsReport({payloads, offline, catalog, window, generatedAt, kind?}): SkillsReport` (pure). `any` → cmd if only cmd has the name, skill if only skill has it; both → skill for how called/read, cmd for typed; none → unlisted.
- `src/uses/collect.ts`: `collectLocalUses(config, host, window, opts?)`, `collectFleetUses(config, window, opts?)` — reuse `loadUsageRuntime`, `defaultRunRemote`; remote args `skills --local-only --format events --since X --until Y`. Offline host → listed in `hosts`, run continues, and its last good payload stays out (no silent stale data).
- `src/cli/skills.ts`: `runSkills(argv, io?, deps?)`: `oas skills [--since 45d] [--until] [--kind cmd|skill] [--status never|rare|used|new] [--format json|text|events] [--local-only]`. Unknown flag / value → exit 2 naming the token. Text: per item kind, name, sessions, uses, last used, harnesses, status + a line with the oldest record per source.
- `bin/oas`: dispatch + help. The file is 1,379 lines, so it must not grow: move the `stats` / `usage` / `dash` help block to `src/cli/help-usage.ts` in the same change.

## Heatmap (repo cli-agent-cmd) [U2][U3][U4]
- K1 kit `_script/illustrate-kits/usage_heatmap.py` + `usage_heatmap.example.json` (stdlib, domain-agnostic, `--spec --out [--style-css]`): 1 self-contained page.
  - View "Heatmap": item rows × day columns, 1-hue scale of sessions per day; filters: kind, harness, machine, text search; row click → drawer with every session (harness, machine, session id with copy, project, day, how, thread link).
  - View "By harness": item × harness, same scale and drawer.
  - View "Least used": tabs never / rare / new, with added date, family, legacy tag, last use, description, copy-names button.
  - Evidence strip: oldest record per source; a source that starts after the window start is named next to the "never" count.
- K2 `_script/illustrate-usage/build.py`: runs `oas skills --since 45d --format json` (or `--in file`), maps it to the kit spec, writes `/data/apps/cmd-pallet/cmd-skill-usage/index.html` atomically; fails loud and keeps the old page when oas fails or a report has 0 rows.
- K3 docs: `illustrate-context.md` route line (heatmap of cmd / skill use → K2), kits README row, `kinds.md` row "Usage heatmap", `cmd-family/illustrate.yml` keywords + refs, `_references/illustrate/intention.md` [U1]-[U4], `oas-use.md` rows for `oas skills`.
- UI plan: main focus = which items to keep or remove. Style = the oas dashboard tokens (`src/dash/page.html` :root, light + dark). States: no match, offline machine, no thread. Keyboard: rows and cells are buttons, Esc closes the drawer. 390 px: heatmap scrolls in its own frame. Copy = end-user words only.

## Retire items
- RT1: the stats extractors of claude, pi and grok take skill names from `detectToolUse`; their own matching code is deleted. Check: `rg -n 'extractSkillReads|"Skill"' src/stats` is empty and the stats tests stay green.
- RT2: `scripts/skill-usage-heatmap.ts` is deleted and its docs point to `oas skills`. Check: `rg -l skill-usage-heatmap` lists only history docs.

## Tasks
1. RED (agent A): `test/uses/*.test.ts` for D1-D7, ledger survives a deleted transcript, resume from offset, history backfill, catalog, report statuses, fleet offline, CLI args, no prompt text in output. Commit.
2. GREEN (agent B, not A): `src/uses/*`, `src/cli/skills.ts`, `bin/oas`; RT1: the stats extractors of claude, pi, grok take their skill names from `detectToolUse` (kind skill or any, how called | read); RT2: delete `scripts/skill-usage-heatmap.ts`, point AGENTS.md and its requirement README to `oas skills`.
3. RED (agent C) then GREEN (agent D) for K1 + K2 (`python3 -m unittest`, spec → html invariants, builder mapping + fail-loud).
4. K3 docs by the lead.
5. Cross-check: the prototype script (independent code) and `oas skills --local-only` on main4 give the same item set for claude + codex + agy; every difference explained by a D-rule.
6. @V on work → PR + merge both repos → tests on main.
7. Deploy: `scripts/install.sh` into `~/.oas` on main4, main2, pad1 (sha check, same as the 2026-12-24 usage plan 5a/5b); `~/.local/bin/oas` on main4 runs the shared checkout → `git pull --ff-only` there. main4 hosts block: `ops/deploy/oas-hosts-config.sh` with peers bhd-main2 + bhd-pad1.
8. Daily cron on main4 `# oas-uses` (installer `ops/deploy/oas-uses-schedule.sh`, same shape as `oas-board-schedule.sh`, `--remove` supported): runs K2. One run refreshes the ledger on all 3 machines (each remote writes its own) and the page.
9. Serve + register on the illustrate board; screenshots at 1320 and 390 px read.

## Acceptance
- A1 [U1] `oas skills` lists cmds and skills with sessions, uses, last use, on 3 live machines.
- A2 [U3] never / rare / new lists for 45 days; new items are never called "never used"; evidence gap stated.
- A3 [U2] heatmap page on the tailnet, HTTP 200, linked on the board; `illustrate-context` routes to it.
- A4 [U4] from any item, the drawer names session id + harness + machine; 3 random rows checked against the raw transcript.
- A5 a second run right after the first gives the same counts.

## Failure modes
| failure | detected by | rescue | test |
|---|---|---|---|
| transcript deleted before the daily run | `oldest` per source | ledger + daily cron | ledger-survival test |
| noise counted as use (lists in prompts, tool output) | cross-check task 5 | D7 | noise fixtures per harness |
| "never used" is wrong because evidence is short | evidence strip | history backfill, named gap | report test |
| remote runs an old oas | host offline with error | deploy step 7 | fleet offline test |
| two runs write the ledger together | busy_timeout, INSERT OR IGNORE | - | parallel add test |
| builder fails | non-zero exit, old page kept | cron log | builder fail test |

## Non-goals
- Removing or merging any cmd / skill: the user decides from the page.
- `_references/*` files as separate items; pi slash commands (pi expands them without a marker; 40 pi files in 45 days).

## Rollback
- Revert commit on main in each repo, rerun install.sh; `oas-uses-schedule.sh --remove`; `probe-serve.sh unregister /cmd-pallet/cmd-skill-usage`. The ledger file is additive and can stay.

## Signoff
