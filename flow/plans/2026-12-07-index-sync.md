# OAS synced small index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development (recommended) or superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Worktree:** /data/c4t/dev/worktrees/oas-index-sync · **Branch:** feat/index-sync · **Base:** main@f677fa8

**Goal:** `oas session list|search` answer from a local replica of every machine's small session index (metadata + short snippet), refreshed by `oas sync`; bodies are never copied. [U2]

**Architecture:** `oas sync` reuses the merged ssh pull (`pullHost`) to run `oas session list --format json --local-only --with-snippet` on each host and writes one replica file per host (separate dir from the v1 live cache). list/search read local rows + replica rows with no ssh; `--fresh` keeps the v1 live fan-out. A user-level cron entry per box runs `oas sync`. read/detail stay ssh passthrough and say plainly when the body is not reachable. [U2]

**Tech Stack:** Bun + TypeScript, `bun test`, bash (deploy + schedule scripts), ssh over tailnet, user crontab.

**Spec:** `flow/plans/2026-12-07-index-sync.design.md` (APPROVED 2026-12-07) · Intention: `flow/intentions/2026-12-07-multi-machine.md`.

Cite key: [U1] "make oas to have the multiple machine feat (like atuin)". [U2] "we are just sync indexing or embedding (like small / metadta) to be able to quickly search , but if the data not available in the host then we will accept that instead of trying to make it being the completed N copied everywhere". [U1-goal] "implement them completely and also deployed and post progress into that slack channel". [Gn] = design Gotcha n (G7 added by this plan). [Qn] = design self-resolved question n.

## Global Constraints
- Replica = per-host JSON in `~/.cache/oas/index/<name>.json`, mode 0600, dir 0700, written temp-file + rename, only by `oas sync` [G1] [G2] [U2]
- Replica row fields: `host, agent, alias, id, title, created_at, updated_at, message_count, snippet`; file also carries `ts` (= sync time) [Q1] [U2]
- Snippet ≤ 500 chars = first user text + last assistant text, secret-pattern redacted; no embeddings, no bodies copied [Q1] [U2]
- Remote call flags stay v1: ssh `-o BatchMode=yes -o ConnectTimeout=5`, `--local-only` on every remote call [U1]
- list/search default = zero ssh calls; `--fresh` = v1 behaviour unchanged [Q3] [G6] [U2]
- Cron marker `# oas-sync`, interval 10 min, installed idempotently [Q3] [G5] [U2]
- `OAS_NO_HOSTS=1` and `--local-only` still ignore `hosts:` (no replica rows) [U1]
- No new dependency, no server, no daemon, no stored credential [U2]
- Repo rules: tests `bun test`; RED tests committed first; never touch `~/.local/bin/oas` or the main2 checkout [U1-goal]

## Review Focus
- Replica never synced for a configured host → list shows local rows + stderr `host <name>: not synced yet, run oas sync`, exit 0 (test in T4) [U2]
- `--fresh --limit 5` must not shrink the replica (live cache and replica are separate dirs) [G7] [U2] (test in T4)
- Query with regex/shell chars or empty snippet rows (session with no user text) must not crash replica search (test in T4) [U2]
- Remote oas older than this feature rejects `--with-snippet` → rows still stored, one warning (test in T3) [G4]
- Snippet text containing a token/secret never lands in replica or JSON output (test in T1) [G2]

## DoD
Binary checks, user-observable [U2] [U1-goal]:
- [ ] D1: `bun test` full suite exit 0 in the worktree, incl. all `test/hosts-*.test.ts` unchanged and green [G6]
- [ ] D2: `oas sync` on main4 prints `main2: synced <N> rows in <X>s` and `~/.cache/oas/index/main2.json` exists, mode 600 [U2]
- [ ] D3: with main2 ssh blocked, `oas session list --format json --limit 0` on main4 still returns `"host":"main2"` rows in under 3 s, no ssh process spawned [U2]
- [ ] D4: `oas session search --text <word only in a main2 title or snippet>` on main4 returns that main2 row, each row text-suffixed `(synced <age> ago)` [U2] [G3]
- [ ] D5: `oas session read <main2 id> --host main2` with main2 blocked exits 1 with `session body lives on main2, not synced (host unreachable)` [U2]
- [ ] D6: `oas session list --fresh --host main2` still does the live ssh pull (v1) [G6]
- [ ] D7: `crontab -l` on main4 AND main2 each contain exactly one `# oas-sync` line after running `ops/deploy/oas-host.sh main2` twice [G5]
- [ ] D8: a fixture session containing `ghp_` + 36 chars is absent from the replica file and from `oas session list --format json` output [G2]
- [ ] D9: `oas --version` on main2 equals the merged `main` SHA [U1-goal]
- [ ] D10: README has an index-sync section (sync, `--fresh`, cron, body-not-synced) [U2]
- [ ] D11: Slack thread 1796628150.324099 has a progress post with D2/D3/D4/D5 results, posted only after verifier PASS + merge + deploy [U1-goal]

## User stories
- S1: As an agent user on main4, I search for a past session with one `oas session search` and it finds main2 sessions instantly, so I do not wait on ssh. [U2] → D3, D4
- S2: As a user, I run (or the schedule runs) `oas sync` so every box holds a small searchable index of the others, so search works while a box is off. [U2] → D2, D7
- S3: As a user, I open a search hit whose body lives on another box, and oas tells me plainly when that box is unreachable instead of faking a copy, so I know to wait. [U2] → D5
- S4: As a user, I see how old each remote row is, so I do not mistake a stale row for live data. [U2] [G3] → D4
- S5: As an operator, I deploy once and both boxes sync on a schedule without duplicate entries. [U1-goal] [G5] → D7, D9
- S6: As an operator, I need `--fresh` live results when I distrust the index. [G6] → D6

## Cases
Worst first; each maps to a DoD check [U2]:
| # | Case | Expected | Task | DoD |
|---|---|---|---|---|
| C1 | Snippet holds a token-like secret | redacted before write; never in replica/JSON | T1 | D8 |
| C2 | `--fresh --limit 5` runs, then plain list | replica still has all rows (separate dir) [G7] | T4 | D1 |
| C3 | sync writes while list reads | list never parses a partial file [G1] | T3 | D1 |
| C4 | Host never synced | local rows + `not synced yet` stderr, exit 0 | T4 | D3 |
| C5 | Remote oas rejects `--with-snippet` | rows kept without snippet, 1 warning [G4] | T3 | D1 |
| C6 | Host unreachable during sync | old replica kept, line `host X: unreachable, replica from <ts> kept` | T3 | D2 |
| C7 | Body host unreachable on read/detail | exit 1, `session body lives on <host>, not synced (host unreachable)` | T6 | D5 |
| C8 | Search text has regex chars / row has no snippet | no crash, plain substring match | T4 | D4 |
| C9 | Deploy run twice | one `# oas-sync` line per box [G5] | T7 | D7 |
| C10 | `--local-only` / `OAS_NO_HOSTS=1` | no replica rows, no ssh | T4 | D1 |
| C11 | Replica older than 1 day | row suffix shows days, not a live look | T4 | D4 |
| C12 | `--host main2` on list | only main2 replica rows, no local rows | T4 | D3 |
| C13 | `--fresh` + offline host | v1 stale-cache path unchanged [G6] | T4 | D6 |

## UI plan: none — CLI only (text/json output). User-visible strings are final text, pinned in tests:
| Where | Final text | End-user meaning |
|---|---|---|
| sync ok line | `<host>: synced <N> rows in <X>s` | index of that box refreshed |
| sync fail line | `host <host>: unreachable, replica from <ts> kept` | box down, old index stays |
| sync no hosts | `no hosts configured` | nothing to sync |
| list row suffix | `(synced <age> ago)` | row comes from the index, not live |
| never synced | `host <host>: not synced yet, run oas sync` | that box has no index yet |
| old remote oas | `host <host>: remote oas has no snippet support, synced without snippets` | search covers titles only for that box |
| read/detail unreachable | `session body lives on <host>, not synced (host unreachable)` | body is only on that box |

## Reuse table (spb-dry)
Searched: `rg` for `snippet|redact|replica|sync|writeCache|readCache|pullHost|mergeRows|crontab` in base `src/ bin/ ops/ test/`; worktrees ≤3 days (oas-dashboard, -green, -red, oas-multi-machine*) via `git diff main...HEAD --stat` + same terms; remote branches ≤3 days. Dashboard worktrees touch `src/stats/*` only (no overlap). `redact`/`snippet` hits: none.
| Task | Rule | Hit | Decision | Why |
|---|---|---|---|---|
| T1 | [Q1] snippet+redact | none in base or worktrees | ADD `src/core/snippet.ts` | no existing helper; design G2 requires redaction |
| T2 | [Q2] --with-snippet | `bin/oas::handleSessionListSubcommand`, `createDetailService` | EXTEND | reuse local list + `adapter.getSessionDetail` |
| T3 | [Q2] pull + write | `src/core/hosts.ts::pullHost,readCache,writeCache,hostMsg` | REUSE (dir param) + ADD `src/core/index-sync.ts` | cache funcs already take `dir`; atomic write exists [G1] |
| T4 | [Q3] local search | `src/cli/multi-host.ts::runMultiHost,mergeRows`, `src/core/list.ts` filter (lines ~270-288) | EXTEND runMultiHost; ADD `filterReplicaRows` mirroring list matcher | same fields matched + snippet |
| T5 | [Q3] sync cmd | `bin/oas` dispatch, `splitHostFlags` | EXTEND | one more subcommand |
| T6 | [Q4] body msg | `multi-host.ts::runRemoteSession`, `hostMsg` | EXTEND | one more branch |
| T7 | [Q3] schedule | `ops/deploy/oas-host.sh`, `test/hosts-deploy-script.test.ts` + `makeFakeSsh` | EXTEND + ADD `ops/deploy/oas-sync-schedule.sh` | same fake-ssh test harness |

## File Structure
- Create `src/core/snippet.ts` (redact + build + per-id snippet cache), `src/core/index-sync.ts` (sync, replica read, filter, age text), `ops/deploy/oas-sync-schedule.sh`
- Modify `src/core/types.ts` (row fields), `src/core/hosts.ts` (messages), `src/cli/multi-host.ts`, `bin/oas`, `ops/deploy/oas-host.sh`, `README.md`
- Tests: `test/index-snippet.test.ts`, `test/index-sync.test.ts`, `test/index-list.test.ts`, `test/index-deploy.test.ts`

## Tasks

### Task 1: Snippet builder + redaction [U2] [G2]
**Files:** Create `src/core/snippet.ts`; Modify `src/core/types.ts` (add `snippet?: string; synced_at?: string` to `SessionSummary`); Test `test/index-snippet.test.ts`
**Interfaces:**
- Produces: `redactSecrets(text: string): string`; `buildSnippet(messages: SessionMessage[]): string` (≤500 chars); `SNIPPET_MAX = 500`
- [ ] **Step 1: Failing tests** (names + assertions): `redacts ghp_ + 36 chars`, `redacts sk-... / xox[bp]-... / "Bearer <token>" / AKIA...`, `buildSnippet joins first user text and last assistant text, length <= 500`, `buildSnippet returns "" when no user text`, `non-secret text unchanged`
- [ ] **Step 2: Run** `bun test test/index-snippet.test.ts` → FAIL (module missing)
- [ ] **Step 3: Implement** the two functions per signatures; one regex list constant; text parts only (skip tool parts)
- [ ] **Step 4: Run** same → PASS
- [ ] **Step 5: Commit** `feat(index-sync): snippet builder with secret redaction`

### Task 2: `session list --with-snippet` (local) [U2] [G4]
**Files:** Modify `bin/oas::handleSessionListSubcommand` (+ BOOLEAN_FLAGS adds `with-snippet`, `fresh`), `src/core/snippet.ts` (add `attachSnippets`); Test `test/index-list.test.ts`
**Interfaces:**
- Consumes: T1 `buildSnippet`; adapter `getSessionDetail(id, {})`
- Produces: `attachSnippets(rows: SessionSummary[], load: (row) => Promise<SessionMessage[]>, cachePath: string): Promise<SessionSummary[]>`; snippet cache `~/.cache/oas/snippets.json` keyed `agent:alias:id:updated_at` so unchanged rows are not re-read
- [ ] **Step 1: Failing tests**: `with-snippet adds snippet to JSON rows`, `second call does not call load for unchanged rows`, `load error for one row leaves snippet "" and others intact`, `without the flag rows have no snippet field`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `attachSnippets` (concurrency 8) and wire the flag in the local list path only
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): list --with-snippet with per-session snippet cache`

### Task 3: Sync engine + replica write [U2] [G1] [G4]
**Files:** Create `src/core/index-sync.ts`; Modify `src/core/hosts.ts` (add `hostMsg.synced, syncFailed, noSnippetSupport`); Test `test/index-sync.test.ts`
**Interfaces:**
- Consumes: `pullHost(host, sub, args, {cacheDir, sshBin})`, `readCache(name, dir)`
- Produces: `defaultReplicaDir(): string` (`~/.cache/oas/index`, honours XDG_CACHE_HOME); `syncHost(host: HostEntry, opts?: PullOpts): Promise<{host: string; ok: boolean; line: string; rows?: number}>`; `syncHosts(hosts: HostEntry[], opts?: PullOpts): Promise<SyncResult[]>`
- [ ] **Step 1: Failing tests** with the existing `makeFakeSsh`: `syncHost writes <dir>/main2.json mode 0600 with ts + rows incl snippet`, `line === "main2: synced 2 rows in <n>s"`, `unreachable keeps old file and line "host main2: unreachable, replica from <ts> kept"`, `remote rejecting --with-snippet retries once without it, rows stored, line contains no-snippet warning`, `concurrent reader loop never sees invalid JSON while syncHost rewrites`, `ssh args carry --local-only --with-snippet`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `syncHost` = `pullHost(host, ["session","list"], ["--format","json","--limit","0","--with-snippet"], {cacheDir: replicaDir})`; on ok:false with non-255/124 failure retry without the flag; reuse `writeCache` atomic rename
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): syncHost/syncHosts into separate replica dir`

### Task 4: list/search from replica, `--fresh` keeps v1 [U2] [G3] [G6] [G7]
**Files:** Modify `src/cli/multi-host.ts::runMultiHost` (+ `fresh` option), `bin/oas` (list + search handlers pass `fresh`), `src/core/index-sync.ts` (add `readReplica`, `filterReplicaRows`, `ageText`); Test `test/index-list.test.ts`
**Interfaces:**
- Produces: `readReplica(host: string, dir?: string): {rows: SessionSummary[]; ts: string} | null`; `filterReplicaRows(rows, q: {q?: string; text?: string; agent?: string; alias?: string}): SessionSummary[]` (case-insensitive substring over id, title, agent, alias, snippet; no regex); `ageText(ts: string, now?: number): string` → `3h`, `2d`, `5m`
- [ ] **Step 1: Failing tests**: `default list makes 0 ssh calls and includes replica rows tagged host + synced_at`, `text row ends "(synced 3h ago)"`, `search --text matches snippet-only word`, `regex chars in query do not throw`, `row without snippet still matches on title`, `never-synced host adds "host main2: not synced yet, run oas sync", exit 0`, `--host main2 returns only main2 rows`, `--local-only and OAS_NO_HOSTS give no replica rows`, `--fresh --limit 5 ssh-pulls and leaves replica file byte-identical`, `--fresh with offline host = v1 stale-cache output`, `--limit applied after merge sorted updated_at desc`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** default branch: local rows (existing `localRows`) + `readReplica` per selected host → `mergeRows(local, replicaResultsAsOk, limit)`; `--fresh` runs the current code path untouched
- [ ] **Step 4: Run** `bun test test/index-list.test.ts test/hosts-*.test.ts` → PASS (v1 tests green)
- [ ] **Step 5: Commit** `feat(index-sync): list/search read the local replica; --fresh keeps live pull`

### Task 5: `oas sync` command [U2]
**Files:** Modify `bin/oas` (dispatch `sync [--host NAME]`, help text); Test `test/index-sync.test.ts`
**Interfaces:**
- Consumes: T3 `syncHosts`, `selectHosts`
- [ ] **Step 1: Failing tests** (spawn `bin/oas` with fake ssh): `oas sync prints one line per host`, `--host main2 syncs only main2`, `unknown host exits 1 with hostMsg.unknownHost`, `no hosts configured prints "no hosts configured" exit 0`, `exit 1 when any host failed, 0 otherwise`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** the subcommand; print `line`s to stdout
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): oas sync command`

### Task 6: Body-not-synced message on read/detail [U2] [Q4]
**Files:** Modify `src/cli/multi-host.ts::runRemoteSession`, `src/core/hosts.ts` (`hostMsg.bodyNotSynced(host)`); Test `test/hosts-read.test.ts` (new cases only)
- [ ] **Step 1: Failing tests**: `unreachable (exit 255) → exit 1, stderr "session body lives on main2, not synced (host unreachable)"`, `timeout (124) → same text`, `remote real error output passes through unchanged`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** the branch on `exitCode 255|124`
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): plain message when a body host is unreachable`

### Task 7: Scheduled sync in deploy [U2] [G5] [U1-goal]
**Files:** Create `ops/deploy/oas-sync-schedule.sh`; Modify `ops/deploy/oas-host.sh` (call it for the remote after the sha check, and for local); Test `test/index-deploy.test.ts`
**Interfaces:**
- Produces: `oas-sync-schedule.sh [ssh-host]` (no arg = local) installs `*/10 * * * * <abs oas> sync >/dev/null 2>&1 # oas-sync` replacing any line containing `# oas-sync`
- [ ] **Step 1: Failing tests** (PATH shims for `crontab` + `ssh`): `installs one marker line`, `run twice → exactly one line`, `existing unrelated cron lines preserved`, `remote form runs crontab via ssh with BatchMode`, `oas-host.sh invokes the schedule script for remote and local`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `crontab -l 2>/dev/null | grep -v '# oas-sync' ; echo line` piped to `crontab -`
- [ ] **Step 4: Run** `bun test test/index-deploy.test.ts test/hosts-deploy-script.test.ts` → PASS
- [ ] **Step 5: Commit** `feat(index-sync): idempotent sync schedule in deploy`

### Task 8: Docs, merge, deploy, live proof [U1-goal]
**Files:** Modify `README.md` (index-sync section: `oas sync`, `--fresh`, schedule, body-not-synced), `CHANGELOG.md`; Test `test/hosts-docs.test.ts` (new asserts: README mentions `oas sync`, `--fresh`, `# oas-sync`)
- [ ] **Step 1: Failing docs assertions** → run → FAIL
- [ ] **Step 2: Write README + CHANGELOG** → run docs test → PASS
- [ ] **Step 3: Full suite** `bun test` → exit 0 (D1); commit `docs(index-sync): README + changelog`
- [ ] **Step 4: After verifier PASS + merge to main:** `ops/deploy/oas-host.sh main2` (twice, D7), run `oas sync` on main4, collect D2 to D9 outputs into `flow/` proof note
- [ ] **Step 5: Post D2/D3/D4/D5 results to Slack thread 1796628150.324099** (D11)

## Self-review
- Spec coverage: Q1 T1; Q2 T2+T3; Q3 T4+T5+T7; Q4 T6; G1 T3; G2 T1; G3 T4; G4 T3; G5 T7; G6 T4; G7 T4 (added: v1 live pull would overwrite a full replica with a partial list, so replica gets its own dir; deviates from design Q2 "existing cache file" wording).
- Types: `SessionSummary.snippet/synced_at` defined T1, used T2-T4; `defaultReplicaDir` T3 used T4/T5.
- Embeddings excluded per [Q1]; no UI.

## spb-gotcha-and-strip-loop
| round | plan SHA | gotcha (open/closed) | tech-lead (open/closed) | strip [OEn] removed | (a) | (b) | @V session + verdict |
|---|---|---|---|---|---|---|---|
| 1 | 5b4cca2 | 5 open / 0 | 1 open / 0 | 0 | FAIL | n/a | verifier-inline (no session id) CONTINUE |

Round 1 open findings (fix in plan, then rerun 2-4):
- [R1-F1] Old remote oas silently ignores unknown `--with-snippet` (parseArgs `bin/oas:421`, exit 0, rows without snippet), so T3 retry-on-failure never fires and C5 warning never shows. Fix: warn when pulled rows lack `snippet` key; drop retry branch. [G4]
- [R1-F2] First sync of a large store exceeds host `timeout_s`=120 (`src/config/hosts.ts:26`; design E2 scan 90 s) because `--with-snippet --limit 0` reads every session; replica never written, snippet cache never persisted, cron retries forever. Fix: T2 persists snippet cache incrementally + caps new snippets per run (rest next run); add test + case. [U2]
- [R1-F3] Replica filter ignores list flags `--last/--since/--until/--roots-only/--sub-only/--children-of` (`bin/oas:1069-1107`) and replica rows may lack `parentSessionId`; default list returns unfiltered remote rows. Fix: apply or explicitly reject each flag on replica path; add case + DoD row. [U2]
- [R1-F4] `snippets.json` written by cron `oas sync`, manual sync and remote-side `--with-snippet` calls concurrently, no atomic write / mode 0600 stated. Fix: temp+rename, 0600, dir 0700; add cron overlap lock (`flock -n`) in T7 line. [G1] [G2] [G5]
- [R1-F5] (a1) work ~1.5-2 d (design) but plan has neither scaffold/lane/integrator shape nor `NO SPLIT: <reason>` line. Fix: add one. (Override 7 RED/GREEN split also unstated.)
- [R1-F6] Copy `remote oas has no snippet support, synced without snippets` is dev jargon (Override 13). Fix: `host <host>: update oas there for text search; synced titles only`.
