# Design: OAS stats dashboard (`oas stats` + `oas dash`)

Status: APPROVED 2026-12-07 (self-resolved per user goal)
Intention: `flow/intentions/2026-12-07-dashboard.md` ([U1]-[U5])
Method: superpower-brainstorming, questions self-resolved with gotcha-coverage + cite-strip-cost-audit.
Goal words: "implement them completely and also deployed and post progress into that slack channel"
Depends on: `2026-12-07-multi-machine.design.md` (D). C cannot ship its [U3] part before D (`hosts:` config + `pullHost()` + cache).
Illustration [U5]: mockup `/tmp/oas-dash-illustrate` (done; shows simulated fields; the shipped product shows none).

## Requirement (verbatim cites)
- [U1] "similarity to <#C0CQMF7UH16>" = look/stack like the slack-board app.
- [U2] dashboard: "project / cli agent / model (axis)", stats "it usage / duration / quota / skills + tools + mcp use".
- [U3] "enroll across machine stats ... (like currently: main2 main4)".
- [U4] "filter / grouping on: axsis vs any of the stats".
- [U5] "make the illustrate ... Given that we are implementing the missing feature into the oas cli".

## Root facts (evidence)
- [E1] slack-board = Python stdlib HTTP + vanilla JS + CSS custom-property styles (`[data-style="linear"]` etc., `web/page.html:12`), Docker, loopback `:8794` + `tailscale serve` https `:18795` (`ops/deploy/deploy.sh`). Look = tokenised themes (`--bg --fg --panel --card --line --accent --radius`), Linear dark default, light themes, `prefers-color-scheme`.
- [E2] oas = bun/TypeScript, adapters in-process (`src/adapters/*`), skill analyzer `src/skill-usage/analyzer.ts:35` (`analyzeSkillUsage`, pi sessions only). `SessionSummary` (`src/core/types.ts:6`) has NO project/model/tokens/tool counts; `SessionMessage` has `modelID?`, `tokens?`, tool parts (`src/core/types.ts:49-60`).
- [E3] Per-agent data actually present on main4 (probed 2026-12-07):

| Agent | project | model | tokens | tool counts | mcp / skills | probe |
|---|---|---|---|---|---|---|
| claude | `cwd` per JSONL record | `message.model` | `message.usage` in/out/cache | `tool_use` names | `mcp__<server>__<tool>` names; `Skill` tool_use | `~/.claude/projects/*/*.jsonl` |
| pi (omp) | session header `cwd` | `model_change.modelId` / `message.model` | `usage.input/output/totalTokens` | toolCall parts | skills = read of `SKILL.md` (existing analyzer) | `~/.pi/agent/sessions/*/*.jsonl` |
| codex | `threads.cwd` | `threads.model` | `threads.tokens_used` (total only) | rollout JSONL (`rollout_path`) | via rollout | `~/.codex/state_5.sqlite` |
| hermes | `sessions.cwd` | `sessions.model` | `input_tokens/output_tokens` (recent rows are 0) | `tool_call_count`, `tool_names` | tool names | `~/.hermes/state.db` |
| zcode | `session.directory` | `message.data.model.modelID` | n/a in sampled schema | `tool_usage` table (Bash 12274, Read 2243, Edit 1293) | tool names | `~/.zcode/cli/db/db.sqlite` |
| opencode | `session.directory` / `project_id` | `session.model` | `tokens_input/output/reasoning/cache_*`, `cost` | `part` table (12 rows) | via parts | `~/.local/share/opencode/opencode.db` |
| grok | `summary.json info.cwd` | not probed | not probed | `chat_history.jsonl` tool_calls | not probed | `~/.grok/sessions` |
| gemini / antigravity | not probed (no store found on this box) | - | - | - | - | - |
- [E4] Quota: no provider quota API is wired anywhere in oas (`grep quota src` = none). `~/.claude/.credentials.json` exists (OAuth) but using it = secret handling + undocumented endpoint.
- [E5] Always-on host: main4, pm2 (`/usr/local/bin/pm2`, systemd `pm2-bhd` enabled), `tailscale serve` https ports 18082..18940 used; `18797` is bound by another process; `8797` and `18799` free (checked 2026-12-07).
- [E6] Mockup callouts: claude sessions missing from main4 config (`~/.claude`, `~/.claude-clipwx`); `pi:omo` path missing (`/data/c4t/dev/bhd/vendor-omo/...`).
- [E7] Remote scan latency can be large (D design [E9]: 90 s on main2 old code).

## Self-resolved questions
| Q | Answer | Reason |
|---|---|---|
| Where does the dashboard live: oas subcommand vs separate app? | **oas subcommand `oas dash`** (bun `Bun.serve`, one HTML file) | Data adapters are TS in-process [E2]; a separate Python app would shell out to `oas stats` (second language, second repo, second deploy). [U5] says "into the oas cli". |
| "Similarity to slack-board" meaning? | Same visual system: CSS-variable theme tokens copied from slack-board (Linear dark default, light via `prefers-color-scheme`), vanilla JS, no framework, tailnet https | [U1] + [E1]. Not a code reuse (different language). |
| Deploy target? | main4, pm2 process `oas-dash`, loopback `:8797`, `tailscale serve --https=18799` (tailnet only) | [E5]; same pattern as slack-board; pm2 + systemd already survive reboot. |
| Quota source? | **Configured caps in `oas.config.yaml` (`quota:`) vs measured usage**; no cap configured -> tile shows "no cap set". No provider API. | [E4]: minimal and honest; never a fake number. Caps are user-owned facts (`{agent|model, metric, per: day|week|month, limit}`). |
| Which agents give model/tokens/tool counts? | claude, pi, codex, hermes, zcode, opencode fully/partially per table [E3]; grok/gemini/antigravity -> fields `null`, shown as `n/a` | Probed facts only; unknown is shown unknown. |
| Server-side or client-side group/filter? | Server computes aggregates via `oas stats --group-by` (R5); page sends the query | Titles/content never leave the box; payload small; CLI and UI share one code path. |
| Cross-machine data path? | D's `pullHost()` running `oas stats --local-only --format json` on each host; dashboard keeps last-good snapshot per host and refreshes in the background every 300 s | [E7]: UI must never wait on a slow/offline host. |
| Auth? | tailnet only (`tailscale serve`, no funnel); API returns aggregates only (no titles, no transcript text) | Same exposure class as slack-board; minimises sensitive data. |

## Approaches
| # | Approach | Effort | Verdict |
|---|---|---|---|
| A | `oas stats` (group-by JSON) + `oas dash` serving one static page from the oas repo, pm2 on main4 | 5-6 d | **CHOSEN** |
| B | Separate Python app (slack-board clone) calling `oas stats` | 7-8 d | rejected: second stack + repo + deploy; same data work needed anyway |
| C | Grafana/Metabase over an exported DB | 6-9 d | rejected: new service, new store, not "similar to slack-board" |
| D | Static HTML regenerated by cron (like the mockup) | 4 d | rejected: no live filter/group on [U4]; stale |

## cite-strip: PRIMARY table
| Your exact words | Files and lines | Required work |
|---|---|---|
| "project / cli agent / model (axis)" | `src/core/types.ts:6` (`SessionSummary`); new `src/stats/types.ts`; adapters `src/adapters/{claude,pi,codex,hermes,zcode,opencode}.ts` | Add optional `getSessionStats?(): SessionStats[]` to `Adapter` (`src/core/types.ts:110`); `SessionStats = {id, agent, alias, project(cwd), model, started, ended, messages, tokens{in,out,cacheRead,cacheWrite}, tools{name:n}, mcp{server:n}, skills{name:n}}`; null when the store lacks it. |
| "it usage / duration / quota / skills + tools + mcp use" | new `src/stats/aggregate.ts`, `src/stats/quota.ts`; `src/skill-usage/analyzer.ts:35` reused for pi skills | Metrics: sessions, messages, tokens, duration (ended-started), tool calls, mcp calls, skill calls; `mcp` = tool names `mcp__<s>__<t>`, `skills` = claude `Skill` tool_use + pi analyzer; `quota:` config block -> used/cap per period, else `null`. |
| "filter / grouping on: axsis vs any of the stats" | new `src/cli/stats.ts`; `bin/oas` command switch (~line 991-1106) | `oas stats --group-by project,agent,model,host,day --metric tokens,duration,tools,mcp,skills,sessions --where agent=claude --min tokens=1000 --since 30d --format json|text`. |
| "enroll across machine stats ... main2 main4" | D `src/core/hosts.ts`; `oas.config.yaml` `hosts:` | `stats` default = local + hosts (`--local-only` for remote); `host` is an axis; failed host listed with stale snapshot age. |
| "dashboard ... similarity to <#C0CQMF7UH16>" | new `src/dash/server.ts`, `src/dash/page.html`; `bin/oas` (`dash` command) | `oas dash serve --port 8797 --host 127.0.0.1`: `GET /` page, `GET /api/stats?...` (same params as CLI), `GET /healthz` (sha). Page: theme tokens from slack-board `web/page.html:12` (Linear dark + light), axis picker, stat picker, filter chips, bar + heat-table + per-host cards, quota meters only when cap set. |
| "make the illustrate for this app for me" | `/tmp/oas-dash-illustrate` (exists) | N/A -- no file change; delivered; copy `template.html` layout into `src/dash/page.html`, drop all "simulated" badges. |
| mockup callouts (data coverage) | `oas.config.yaml` | Add claude entries (`~/.claude`, `~/.claude-clipwx` -> alias `main`, `clipwx`); remove/repair `pi:omo` path; verify each shows rows in `oas stats`. |

## cite-strip: secondary cost comparison
| quote | init solutions | strip solutions | why strip still meets quote |
|---|---|---|---|
| dashboard w/ axes + stats + filter/group | separate Python app + DB export + provider quota APIs (9-12 d) | `oas stats` + `oas dash` in repo, caps from config (5-6 d) | all [U2]-[U4] outputs present; quota honest; skip 2nd stack + provider OAuth |
| multi-machine | own collector (3 d) | reuse D `pullHost()` (0.5 d extra) | [U3] "Base on tooling that oas have" |
Cost buckets (work-days): authoring 0.5 · decision round 0 · execution 5-6 (adapters stats 2.5, aggregate+CLI 1, server+page 1.5, deploy+proof 0.5-1) · upkeep 0.2/yr per adapter format change · rework risk 0.5 (per-agent field gaps) · total ~6.2-7.2; init ~10-13.
Verdict: strip-cost-now. Removed obligations: provider quota clients, DB export, second app, a cron regenerator, auth layer.

## Design
- `oas stats` is the single data path; `oas dash` imports the same aggregator.
- Raw rows per host cached to `~/.cache/oas/stats/<host>.json` (0600, metadata only: no titles, no text); dashboard aggregates over cached raw rows per query -> instant UI.
- Group/filter semantics: `--group-by` takes 1-2 axes; metrics sum (tokens, tools, mcp, skills, sessions, messages) or sum (duration); `--where axis=value[,value]` exact match; `--min metric=N` keeps groups with metric >= N.
- UI (UI plan below) = Linear-style tokens identical to slack-board [E1].

## UI plan
- Main focus: one pivot table + bar list answering "which <axis> consumed which <stat>"; first screen = group by agent, metric sessions+tokens, last 30 days, all hosts.
- Layout WHY: top bar (title, host chips with online/stale state, range), left rail axis + stat pickers, centre chart + table, right none. Matches slack-board top bar / chip pattern so users already know it.
- Copy (final): title `OAS usage`; host chip `main2 · 12 min ago` / `main2 · offline · cached 3 h ago`; empty `No sessions match these filters`; unknown cell `n/a` (tooltip `This agent does not store tokens`); quota tile `No cap set` + hint `Set quota in oas.config.yaml`. No dev explanation text, no "simulated" labels.
- States: loading skeleton, empty, error banner (`Could not load stats`), host stale/offline, quota unset, agent without field (`n/a`).
- A11y: keyboard-operable pickers (native `select`/buttons), visible focus ring, text + number next to every bar (no colour-only), AA contrast in both themes, tables with headers; mobile 16px gutter, no horizontal page scroll.
- Dev-copy guard Task: test greps `src/dash/page.html` for banned words (`simulated`, `TODO`, `mock`, `R1`..`R5`).
- UI DoD rows: group-by each axis renders; filter chip removes rows; stale host shown; quota unset tile; dark + light screenshots at 1280 and 390 px.

## Gotcha coverage (self-resolved)
| # | Trigger -> wrong result | Safeguard | Assertion (fails today) |
|---|---|---|---|
| G1 | fake numbers in shipped UI (mockup simulated fields) | every field null-or-measured; page has no seed data | test: page + API with zero sessions render `n/a`/empty, no numbers |
| G2 | agent lacks tokens (hermes rows 0, zcode none) summed as 0 -> misleading totals | `null` stays null; totals show `n/a` when all null, `partial` mark when some null | test: mixed null/number group -> partial flag |
| G3 | duration of a 3-day idle session inflates "usage" | duration = sum of message gaps capped at 30 min (active time) where timestamps exist, else `n/a` | test: 2 messages 3 d apart -> <= 30 min |
| G4 | mcp tool naming differs per agent | rule only `mcp__<server>__<tool>` (claude/pi) and tool_names containing it; others count as plain tools; unknown listed under server `unknown` never guessed | test with sample names |
| G5 | project = cwd differing spellings (symlink `~/Documents/Projects/bhd/x` vs `/data/c4t/dev/bhd/x`, worktrees) | project = realpath then repo-root basename; worktree `/data/worktrees/<name>-<branch>` -> map via `git rev-parse --git-common-dir` when exists, else cwd basename | test: symlink + worktree fixtures -> same project |
| G6 | scan of 9 GB stores per UI query | UI reads cached snapshot; refresh in background 300 s, single in-flight refresh per host; claude/pi parse reuses analyzer fingerprint cache (`src/skill-usage/cache.ts`) keyed by file mtime+size | test: 2 queries -> 1 scan; benchmark recorded in proof |
| G7 | offline/slow host blocks page | D timeout + last-good snapshot, chip shows age | test: hanging ssh stub -> response < 1 s with stale chip |
| G8 | titles/content leaked via API | API schema = aggregates only | test: response JSON contains no `title` key |
| G9 | quota cap unit mismatch (tokens vs requests) | cap declares `metric` from the stat list, validated at config load; unknown metric -> config error | test |
| G10 | pm2/serve port collision (`18797` taken [E5]) | deploy script checks port free before `serve`; uses 18799 | deploy proof |
| G11 | pm2 process dies silently | `/healthz` returns sha + last refresh ts; deploy proof curls through the https tailnet URL | deploy proof |
| G12 | all dashboards share one env var for port in several places | single accessor `getDashConfig()` reads `OAS_DASH_PORT` / `OAS_DASH_HOST` once | test: grep `process.env.OAS_DASH` only in config module |
| G13 | sessions on boxes w/o required config (claude paths missing) silently absent [E6] | `oas stats` prints per-agent row counts to stderr; config updated; dashboard shows a `coverage` line per host (agents with 0 rows flagged) | test |

## Files expected
- new: `src/stats/{types,aggregate,quota}.ts`, `src/cli/stats.ts`, `src/dash/{server.ts,page.html}`, `ops/deploy/oas-dash.sh`, `ops/deploy/ecosystem.oas-dash.cjs`, tests `test/stats-*.test.ts`, `test/dash-*.test.ts`
- edit: `src/core/types.ts` (Adapter, optional `getSessionStats`), `src/adapters/{claude,pi,codex,hermes,zcode,opencode}.ts`, `src/config/{types,validate}.ts` (`quota:`), `bin/oas`, `oas.config.yaml`, `README.md`
- TDD per AGENTS.md: RED tests committed first.

## Deploy + live proof steps
1. Merge to `main`, push. Order: D first, then C.
2. `ops/deploy/oas-dash.sh` on main4: verify `8797`/`18799` free; `pm2 startOrReload ops/deploy/ecosystem.oas-dash.cjs` (cwd = repo, `bun bin/oas dash serve --port 8797`); `pm2 save`; `tailscale serve --bg --https=18799 http://127.0.0.1:8797`; wait for `/healthz` sha == `git rev-parse --short HEAD` (pattern of slack-board `deploy.sh`).
3. main2 stats: needs D deployed (`oas-host.sh bhd-main2`); main2 config gets claude path check.
4. Proof (binary, user-observable): open `https://bhd-main4.raven-tuatara.ts.net:18799/` in abw: both host chips present (main4, main2) with real numbers; group by project/agent/model each change the table; filter `agent=claude` + min tokens works; screenshot dark + light; `curl .../api/stats` has no `title`; stop main2 ssh (temp bad host) -> chip shows stale, page still loads.
5. `oas stats --group-by agent --format json` on main4 equals the page numbers for the same query (cross-check).
6. Stop old mockup afterwards: `pm2 delete oas-dash-illustrate && pm2 save`, update `_STATE.md` (new pm2 entry + serve port).
7. Post progress to Slack thread (1796628108.817049) after verifier PASS + merge + deploy.

## Adjacent paths (checked)
- `oas session list` JSON stays unchanged (stats are a separate command) -> no break for existing consumers.
- `src/skill-usage` pi-only code is reused, not generalised, except claude `Skill` tool_use counted in the new claude stats extractor.
- TUI untouched.
- `_STATE.md`: new pm2 + serve entry added at deploy (rule: local state ledger).
- `docs/RFC-unified-dashboard.md` (draft, 2026-04, TUI thread/timeline view) is a different feature; not superseded, not used.

## Assumptions
- [A1] codex tool counts from `rollout_path` JSONL are cheap enough · not checked: measure in G6 benchmark; if not, codex tools `n/a` in v1 (outcome still satisfies [U2] for other agents).
- [A2] grok model/tokens exist in `chat_history.jsonl` · not checked: probe in RED-test step; else `n/a`.
- [A3] `tailscale serve` permitted for user `bhd` without sudo (used by slack-board) · not checked: deploy step 2.
