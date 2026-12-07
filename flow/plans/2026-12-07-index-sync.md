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
- Cron marker `# oas-sync`, interval 10 min, installed idempotently; line = `PATH=<dir of abs bun>:/usr/local/bin:/usr/bin:/bin flock -n -E 0 $HOME/.cache/oas/sync.lock <abs oas> sync`, so cron's minimal PATH finds bun and an overlapping run skips with exit 0; schedule script runs `mkdir -p -m 0700 ~/.cache/oas` (local or via ssh) before installing; output goes to `~/.cache/oas/sync.log` (not /dev/null), so failures are visible [Q3] [G5] [U2]
- Output rule: `formatSessionsJson` emits `snippet` and `synced_at` ONLY when set (`!== undefined`), like `host`/`stale`; text row appends ` (synced <age> ago)` ONLY when `synced_at` is set. The suffix is appended AFTER `truncateText(row, 100)` in `formatSessionRow`/`formatSessionRowSimple` (truncate the base row, then add the suffix), so it survives long titles in non-`--full` output [U2] [G3]. So single-host and `--fresh` output stays byte-identical to v1 (existing json/text tests stay green) [U1] [U2]
- `~/.cache/oas/snippets.json`: on every save keep ONLY keys of the rows of the current call (older keys, incl. old `updated_at` variants, are dropped), so the file never grows without bound; temp-file + rename, mode 0600, dir 0700 (same as replica) [G1] [G2] [U2]
- One sync run reads at most `SNIPPET_CAP = 200` new snippets per host call; the rest fill on the next run, so a first sync always ends inside host `timeout_s` (120 s); the new snippets are taken newest `updated_at` first, so a capped first sync indexes the most recent sessions first [U2]
- `syncHost` never trusts `pullHost`'s ok: after the pull it re-reads the replica with `readReplica` and requires `ts` >= sync start; else `ok:false`, line `host <host>: replica not written, sync failed` (no `synced` line). Unreachable with no prior replica: line `host <host>: unreachable, no replica yet`, `ok:false`. `oas sync` exits 1 if any host `ok:false` [U2]
- Replica path accepts `--agent --alias --q --text --last --since --until --limit --host --format`; rejects `--roots-only --sub-only --children-of` (replica rows carry no parent id) [U2]
- Size/split: ~1.5-2 days; NO SPLIT: T1-T8 share `SessionSummary` and `bin/oas`, one lane keeps one writer on both. Serial order T1..T8. RED tests (Step 1 of each task) commit before the GREEN step in the same task [U1-goal]
- Hosts config source: `~/.config/oas/config.yaml` (loaded by `bin/oas::loadConfig`, README Multi-machine schema). Deploy provisions it with `ops/deploy/oas-hosts-config.sh`: idempotent managed block `# oas-hosts begin` .. `# oas-hosts end` holding `hosts:` with the peer; if a `hosts:` key already exists OUTSIDE the block the script leaves the file untouched and exits 0 (existing config wins); other keys kept; file mode 0600, dir 0700 [U1-goal] [U2]
- Every `pullHost` failure (ssh 255, remote exit 127, non-JSON output, timeout 124) uses ONE sync line text: `host <host>: unreachable, replica from <ts> kept` or `host <host>: unreachable, no replica yet`; `unreachable` here means "pull failed", detail goes to stderr from `pullHost` unchanged [U2]
- `OAS_NO_HOSTS=1` and `--local-only` still ignore `hosts:` (no replica rows) [U1]
- No new dependency, no server, no daemon, no stored credential [U2]
- Repo rules: tests `bun test`; RED tests committed first; never touch `~/.local/bin/oas` or the main2 checkout [U1-goal]

## Review Focus
- Replica never synced for a configured host → list shows local rows + stderr `host <name>: not synced yet, run oas sync`, exit 0 (test in T4) [U2]
- `--fresh --limit 5` must not shrink the replica (live cache and replica are separate dirs) [G7] [U2] (test in T4)
- Replica file cannot be written (read-only dir) -> `replica not written, sync failed`, never `synced N rows` (test in T3) [U2]
- Host unreachable and no replica yet -> `unreachable, no replica yet`, sync exit 1 (tests in T3, T5) [U2]
- Query with regex/shell chars or empty snippet rows (session with no user text) must not crash replica search (test in T4) [U2]
- Remote oas older than this feature silently ignores `--with-snippet` (exit 0, rows without `snippet` key) → rows stored, one warning (test in T3) [G4]
- First sync of a large store stays under 120 s: snippet cache saved after each batch, cap per run (test in T2) [U2]
- Replica list with `--last/--since/--until` filters by `updated_at`; with `--roots-only/--sub-only/--children-of` exits 1 with a clear text (test in T4) [U2]
- Two `oas sync` runs overlap → second exits at once; snippet cache never partial (tests in T2, T7) [G1]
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
- [ ] D12: `oas session list --last 1d --format json` on main4 returns only rows with `updated_at` in the last day, and `--roots-only` exits 1 with `--roots-only needs live data, add --fresh` [U2]
- [ ] D14: the installed cron line, run under `env -i HOME=$HOME /bin/sh -c '<line command>'` on main4 AND main2, exits 0 and refreshes `index/<host>.json` `ts` (proves cron PATH finds bun); on a box with no `~/.cache/oas`, the schedule script creates it mode 700 first [G5] [U2]
- [ ] D13: first `oas sync` with an empty snippet cache finishes under 120 s and a second run completes the rest; `snippets.json` mode 600 [U2]
- [ ] D15: with main2 ssh blocked and `index/main2.json` absent, `oas sync` prints `host main2: unreachable, no replica yet` and exits 1; with the replica dir read-only it prints `host main2: replica not written, sync failed` and exits 1 [U2]
- [ ] D16: after `ops/deploy/oas-host.sh main2` run twice, `~/.config/oas/config.yaml` on main4 AND main2 each contain exactly one `# oas-hosts begin` block with the peer host; `oas sync` there does NOT print `no hosts configured` [U1-goal] [U2]
- [ ] D11: Slack thread 1796628150.324099 has a progress post with D2/D3/D4/D5 results, posted only after verifier PASS + merge + deploy [U1-goal]

## User stories
- S1: As an agent user on main4, I search for a past session with one `oas session search` and it finds main2 sessions instantly, so I do not wait on ssh. [U2] → D3, D4
- S2: As a user, I run (or the schedule runs) `oas sync` so every box holds a small searchable index of the others, so search works while a box is off. [U2] → D2, D7
- S3: As a user, I open a search hit whose body lives on another box, and oas tells me plainly when that box is unreachable instead of faking a copy, so I know to wait. [U2] → D5
- S4: As a user, I see how old each remote row is, so I do not mistake a stale row for live data. [U2] [G3] → D4
- S5: As an operator, I deploy once and both boxes know each other as hosts and sync on a schedule without duplicate entries. [U1-goal] [G5] → D7, D9, D16
- S6: As an operator, I need `--fresh` live results when I distrust the index. [G6] → D6

## Cases
Worst first; each maps to a DoD check [U2]:
| # | Case | Expected | Task | DoD |
|---|---|---|---|---|
| C1 | Snippet holds a token-like secret | redacted before write; never in replica/JSON | T1 | D8 |
| C2 | `--fresh --limit 5` runs, then plain list | replica still has all rows (separate dir) [G7] | T4 | D1 |
| C3 | sync writes while list reads | list never parses a partial file [G1] | T3 | D1 |
| C4 | Host never synced | local rows + `not synced yet` stderr, exit 0 | T4 | D3 |
| C5 | Remote oas ignores `--with-snippet` (rows lack `snippet` key) | rows kept without snippet, 1 warning [G4] | T3 | D1 |
| C6 | Host unreachable during sync | old replica kept, line `host X: unreachable, replica from <ts> kept` | T3 | D2 |
| C7 | Body host unreachable on read/detail | exit 1, `session body lives on <host>, not synced (host unreachable)` | T6 | D5 |
| C8 | Search text has regex chars / row has no snippet | no crash, plain substring match | T4 | D4 |
| C9 | Deploy run twice | one `# oas-sync` line per box [G5] | T7 | D7 |
| C10 | `--local-only` / `OAS_NO_HOSTS=1` | no replica rows, no ssh | T4 | D1 |
| C11 | Replica older than 1 day | row suffix shows days, not a live look | T4 | D4 |
| C12 | `--host main2` on list | only main2 replica rows, no local rows | T4 | D3 |
| C13 | `--fresh` + offline host | v1 stale-cache path unchanged [G6] | T4 | D6 |
| C14 | `--last/--since/--until` on replica list | rows filtered by `updated_at` | T4 | D12 |
| C15 | `--roots-only/--sub-only/--children-of` on replica list | exit 1, `<flag> needs live data, add --fresh` | T4 | D12 |
| C16 | First sync, 1000+ sessions | snippets capped per run, cache saved per batch, replica written inside 120 s | T2 | D13 |
| C17 | Cron sync overlaps manual sync | second run skips (flock `-E 0`, exit 0), snippets.json never partial | T7 | D13 |
| C18 | Cron runs with minimal PATH (no `~/.bun/bin`) | line sets PATH to bun dir, sync works under `env -i` | T7 | D14 |
| C20 | Host unreachable, no prior replica | line `host X: unreachable, no replica yet`, ok:false, sync exit 1 | T3 | D15 |
| C21 | pullHost ok but replica file not written (write failure swallowed) | line `host X: replica not written, sync failed`, no `synced` line, exit 1 | T3 | D15 |
| C22 | First sync capped at 200 snippets | newest `updated_at` rows get snippets first | T2 | D13 |
| C23 | Box has no hosts config (main4 has no `~/.config/oas`; main2 has none under `hosts:`) | deploy writes managed `hosts:` block, 0600, dir 0700; sync no longer prints `no hosts configured` | T7 | D16 |
| C24 | Config already has own `hosts:` outside the block, or deploy runs twice | file untouched / exactly one block | T7 | D16 |
| C25 | Pull fails with remote exit 127, non-JSON stdout, or timeout 124 | same `unreachable ...` sync line as 255, ok:false, exit 1 | T3 | D15 |
| C19 | Fresh box, no `~/.cache/oas` | schedule script creates dir 0700 before install, flock can create lock | T7 | D14 |

## UI plan
None, CLI only (text/json output). User-visible strings are final text, pinned in tests:
| Where | Final text | End-user meaning |
|---|---|---|
| sync ok line | `<host>: synced <N> rows in <X>s` | index of that box refreshed |
| sync fail line | `host <host>: unreachable, replica from <ts> kept` | box down, old index stays |
| sync fail (any pull error: 255, 127, bad JSON, 124) | same two lines, detail on stderr | pull failed |
| sync fail, no replica | `host <host>: unreachable, no replica yet` | box down and never indexed |
| sync write fail | `host <host>: replica not written, sync failed` | index file could not be saved |
| sync no hosts | `no hosts configured` | nothing to sync |
| list row suffix | `(synced <age> ago)` | row comes from the index, not live |
| never synced | `host <host>: not synced yet, run oas sync` | that box has no index yet |
| old remote oas | `host <host>: update oas there for text search; synced titles only` | search covers titles only for that box |
| replica needs live | `<flag> needs live data, add --fresh` | filter not possible on the index |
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
- Create `src/core/snippet.ts` (redact + build + per-id snippet cache), `src/core/index-sync.ts` (sync, replica read, filter, age text), `ops/deploy/oas-sync-schedule.sh`, `ops/deploy/oas-hosts-config.sh`
- Modify `src/core/types.ts` (row fields), `src/core/hosts.ts` (messages), `src/cli/multi-host.ts`, `src/cli/formatters/json.ts::formatSessionsJson` (emit `snippet`/`synced_at` only when set), `src/cli/formatters/text.ts::formatSessionRow` + `formatSessionRowSimple` (synced suffix; param type gains `synced_at`), `src/cli/list.ts::runListCommand` (new `ListOptions.decorate?: (rows) => Promise<SessionSummary[]>`, run on the final rows before formatting), `bin/oas`, `ops/deploy/oas-host.sh`, `README.md`
- Tests: `test/formatters-snippet.test.ts`, `test/index-snippet.test.ts`, `test/index-sync.test.ts`, `test/index-list.test.ts`, `test/index-deploy.test.ts`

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
**Files:** Modify `bin/oas::handleSessionListSubcommand` (+ BOOLEAN_FLAGS adds `with-snippet`, `fresh`; passes `decorate` that calls `attachSnippets`), `src/cli/list.ts::runListCommand` (`ListOptions.decorate`), `src/cli/formatters/json.ts::formatSessionsJson` (emit `snippet`/`synced_at` only when set), `src/core/snippet.ts` (add `attachSnippets`, `writeSnippetCache`); Test `test/formatters-snippet.test.ts`, `test/index-list.test.ts`
**Interfaces:**
- Consumes: T1 `buildSnippet`; adapter `getSessionDetail(id, {})`
- Produces: `attachSnippets(rows: SessionSummary[], load: (row) => Promise<SessionMessage[]>, cachePath: string, opts?: {cap?: number}): Promise<SessionSummary[]>` (default cap `SNIPPET_CAP = 200` new reads per call, new rows ordered `updated_at` desc before the cap; rows over the cap get `snippet: ""` and fill next run; cache saved after every batch of 8); snippet cache `~/.cache/oas/snippets.json` keyed `agent:alias:id:updated_at` so unchanged rows are not re-read; written temp-file + rename, mode 0600, dir 0700; on save the cache keeps only keys of the rows passed in this call (prune)
- [ ] **Step 1: Failing tests**: `formatSessionsJson emits snippet and synced_at when set`, `formatSessionsJson output is byte-identical to v1 when both unset (no snippet/synced_at keys, even for snippet "" absent)`, `formatSessionsJson keeps snippet "" when set to empty string`, `runListCommand calls decorate once on the final rows and prints decorated snippets in JSON`, `runListCommand without decorate unchanged`, `snippets.json drops keys of rows no longer listed and drops the old updated_at key after a row changed (file key count equals current row count)`, `with-snippet adds snippet to JSON rows`, `second call does not call load for unchanged rows`, `load error for one row leaves snippet "" and others intact`, `without the flag rows have no snippet field`, `cap 3 over 10 new rows reads exactly 3 and cache file holds 3`, `cap 3 reads the 3 rows with the newest updated_at first (input in random order)`, `cache is saved after each batch (kill after batch 1 leaves batch 1 on disk)`, `snippets.json mode 0600, dir 0700, no temp file left`, `two concurrent attachSnippets calls leave valid JSON`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `attachSnippets` (concurrency 8, cap, per-batch atomic save) and edit `formatSessionsJson` (spread `...(session.snippet !== undefined ? { snippet: session.snippet } : {})`, same for `synced_at`), add `decorate` to `runListCommand`, wire the flag in the local list path only
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): list --with-snippet with per-session snippet cache`

### Task 3: Sync engine + replica write [U2] [G1] [G4]
**Files:** Create `src/core/index-sync.ts`; Modify `src/core/hosts.ts` (add `hostMsg.synced, syncFailed, noReplicaYet, notWritten, noSnippetSupport`); Test `test/index-sync.test.ts`
**Interfaces:**
- Consumes: `pullHost(host, sub, args, {cacheDir, sshBin})`, `readCache(name, dir)`; `readReplica` (defined in T4, same file: implement it in T3 and T4 only adds filters)
- Produces: `defaultReplicaDir(): string` (`~/.cache/oas/index`, honours XDG_CACHE_HOME); `syncHost(host: HostEntry, opts?: PullOpts): Promise<{host: string; ok: boolean; line: string; rows?: number}>`; `syncHosts(hosts: HostEntry[], opts?: PullOpts): Promise<SyncResult[]>`
- [ ] **Step 1: Failing tests** with the existing `makeFakeSsh`: `syncHost writes <dir>/main2.json mode 0600 with ts + rows incl snippet`, `line === "main2: synced 2 rows in <n>s"`, `unreachable keeps old file and line "host main2: unreachable, replica from <ts> kept"`, `unreachable with no prior file: ok false, line "host main2: unreachable, no replica yet", no file created`, `replica dir read-only (pullHost cache write fails): ok false, line "host main2: replica not written, sync failed", line lacks "synced"`, `remote that ignores --with-snippet (rows without snippet key) stores rows and line ends with "update oas there for text search; synced titles only"`, `rows with snippet key (even "") give no warning`, `concurrent reader loop never sees invalid JSON while syncHost rewrites`, `ssh args carry --local-only --with-snippet`, `remote exit 127 / non-JSON stdout / exit 124 each give the same "host main2: unreachable, ..." line (with and without prior replica), ok false`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `syncHost` = `pullHost(host, ["session","list"], ["--format","json","--limit","0","--with-snippet"], {cacheDir: replicaDir})`; after pullHost, call `readReplica(host.name, dir)`; null or `ts` older than the sync start -> return the `replica not written` result; else, if rows exist and none has a `snippet` key, append the `noSnippetSupport` warning to `line` (no retry: old oas exits 0); reuse `writeCache` atomic rename
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(index-sync): syncHost/syncHosts into separate replica dir`

### Task 4: list/search from replica, `--fresh` keeps v1 [U2] [G3] [G6] [G7]
**Files:** Modify `src/cli/multi-host.ts::runMultiHost` (+ `fresh` option), `bin/oas` (list + search handlers pass `fresh`), `src/core/index-sync.ts` (add `filterReplicaRows`, `ageText`; `readReplica` already exists from T3), `src/cli/formatters/text.ts::formatSessionRow` and `formatSessionRowSimple` (append ` (synced <age> ago)` using `ageText` when `synced_at` is set, AFTER the `truncateText(row, 100)` call, never before; widen the Simple param type with `synced_at?: string`), `src/cli/multi-host.ts` text path (already calls both formatters, lines ~192); Test `test/formatters-snippet.test.ts`, `test/index-list.test.ts`
**Interfaces:**
- Produces: `readReplica(host: string, dir?: string): {rows: SessionSummary[]; ts: string} | null`; `filterReplicaRows(rows, q: {q?: string; text?: string; agent?: string; alias?: string; sinceMs?: number; untilMs?: number}): SessionSummary[]` (case-insensitive substring over id, title, agent, alias, snippet; no regex; `updated_at` window for since/until); `replicaUnsupportedFlag(options): string | null` returns first of `roots-only|sub-only|children-of` present. `bin/oas` converts `--last 1d` / `--since` / `--until` with the existing time parser into `sinceMs/untilMs` before the replica call; `ageText(ts: string, now?: number): string` → `3h`, `2d`, `5m`
- [ ] **Step 1: Failing tests**: `formatSessionRow with synced_at 3h old ends "(synced 3h ago)"`, `formatSessionRowSimple with synced_at ends with the same suffix`, `formatSessionRow with a 150-char title, non-full mode, synced_at 3h old: row ends "(synced 3h ago)" and the title part is truncated with "..."`, `formatSessionRowSimple with a 150-char title ends with the suffix`, `both formatters output byte-identical to v1 when synced_at unset`, `replica JSON rows through multi-host keep snippet and synced_at`, `default list makes 0 ssh calls and includes replica rows tagged host + synced_at`, `text row ends "(synced 3h ago)"`, `search --text matches snippet-only word`, `regex chars in query do not throw`, `row without snippet still matches on title`, `never-synced host adds "host main2: not synced yet, run oas sync", exit 0`, `--host main2 returns only main2 rows`, `--local-only and OAS_NO_HOSTS give no replica rows`, `--fresh --limit 5 ssh-pulls and leaves replica file byte-identical`, `--fresh with offline host = v1 stale-cache output`, `search --text matches snippet-only word in --format json output and the row carries its snippet`, `--limit applied after merge sorted updated_at desc`, `--last 1d keeps only rows updated in the last day`, `--since/--until window`, `--roots-only exits 1 with "--roots-only needs live data, add --fresh" (same for --sub-only, --children-of)`, `the three rejected flags still work with --fresh`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** default branch: local rows (existing `localRows`) + `readReplica` per selected host → `mergeRows(local, replicaResultsAsOk, limit)`; `--fresh` runs the current code path untouched
- [ ] **Step 4: Run** `bun test test/index-list.test.ts test/hosts-*.test.ts` → PASS (v1 tests green)
- [ ] **Step 5: Commit** `feat(index-sync): list/search read the local replica; --fresh keeps live pull`

### Task 5: `oas sync` command [U2]
**Files:** Modify `bin/oas` (dispatch `sync [--host NAME]`, help text); Test `test/index-sync.test.ts`
**Interfaces:**
- Consumes: T3 `syncHosts`, `selectHosts`
- [ ] **Step 1: Failing tests** (spawn `bin/oas` with fake ssh): `oas sync prints one line per host`, `--host main2 syncs only main2`, `unknown host exits 1 with hostMsg.unknownHost`, `no hosts configured prints "no hosts configured" exit 0`, `exit 1 when any host failed (unreachable with old replica, unreachable with no replica, or replica not written), 0 otherwise`, `unreachable with no replica prints "host main2: unreachable, no replica yet" and exits 1`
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

### Task 7: Hosts config + scheduled sync in deploy [U2] [G5] [U1-goal]
**Files:** Create `ops/deploy/oas-sync-schedule.sh`, `ops/deploy/oas-hosts-config.sh`; Modify `ops/deploy/oas-host.sh` (call both for the remote after the sha check, and for local); Test `test/index-deploy.test.ts`
**Interfaces:**
- Produces: `oas-hosts-config.sh [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS` (no `--ssh` = local `~/.config/oas/config.yaml`; with `--ssh` = same edit via ssh BatchMode). Steps: `mkdir -p -m 0700 ~/.config/oas`; if a `hosts:` line exists outside the managed block, print `hosts: already configured, left untouched`, exit 0; else replace the `# oas-hosts begin..end` block (or append it) with `hosts:` + one entry (`name`, `ssh`, `oas`, `enabled: true`, `timeout_s: 120`); `chmod 0600`. `oas-host.sh main2` calls it for main4 (peer main2) and via ssh for main2 (peer main4; main4 ssh alias + abs oas path come from env `OAS_PEER_SSH_MAIN4` / `OAS_PEER_OAS_MAIN4`, fail loud if unset)
- Produces: `oas-sync-schedule.sh [ssh-host]` (no arg = local) first `mkdir -p -m 0700 $HOME/.cache/oas` (local, or via ssh for the remote form), resolves abs `oas` and abs `bun` (`command -v`, fail loud if missing), then installs `*/10 * * * * PATH=<bun dir>:/usr/local/bin:/usr/bin:/bin flock -n -E 0 $HOME/.cache/oas/sync.lock <abs oas> sync >>$HOME/.cache/oas/sync.log 2>&1 # oas-sync` replacing any line containing `# oas-sync`
- [ ] **Step 1: Failing tests** (PATH shims for `crontab` + `ssh`): hosts config: `fresh HOME gets config.yaml mode 0600, dir 0700, one begin/end block with the peer`, `run twice -> exactly one block`, `existing unrelated keys (host_name) preserved`, `existing hosts: outside the block -> file byte-identical, message printed, exit 0`, `loadConfigFromFile parses hosts[0].name/ssh/oas`, `oas sync with that config does not print "no hosts configured"`, `missing --peer-oas -> exit 1, no file written`; schedule: `installs one marker line`, `run twice → exactly one line`, `existing unrelated cron lines preserved`, `installed line contains flock -n -E 0 and the lock path`, `installed line sets PATH containing the bun dir`, `installed line does not redirect to /dev/null`, `second process started while the first holds the lock exits 0 (via -E 0, not 1) without running sync`, `fresh HOME without .cache/oas: script creates dir mode 0700 before crontab install`, `installed line run under env -i with shim bun on the line's PATH only → sync runs (exit 0)`, `missing bun → script exits 1 with message, no crontab change`, `remote form runs crontab via ssh with BatchMode`, `oas-host.sh invokes the schedule script and the hosts-config script for remote and local`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** both scripts (hosts-config first, so sync has hosts before the first cron run); `crontab -l 2>/dev/null | grep -v '# oas-sync' ; echo line` piped to `crontab -`
- [ ] **Step 4: Run** `bun test test/index-deploy.test.ts test/hosts-deploy-script.test.ts` → PASS
- [ ] **Step 5: Commit** `feat(index-sync): idempotent hosts config + sync schedule in deploy`

### Task 8: Docs, merge, deploy, live proof [U1-goal]
**Files:** Modify `README.md` (index-sync section: `oas sync`, `--fresh`, schedule, body-not-synced), `CHANGELOG.md`; Test `test/hosts-docs.test.ts` (new asserts: README mentions `oas sync`, `--fresh`, `# oas-sync`)
- [ ] **Step 1: Failing docs assertions** → run → FAIL
- [ ] **Step 2: Write README + CHANGELOG** → run docs test → PASS
- [ ] **Step 3: Full suite** `bun test` → exit 0 (D1); commit `docs(index-sync): README + changelog`
- [ ] **Step 4: After verifier PASS + merge to main:** `ops/deploy/oas-host.sh main2` (twice, D7, D16), run `oas sync` on main4, collect D2 to D9 + D16 outputs into `flow/` proof note
- [ ] **Step 5: Post D2/D3/D4/D5 results to Slack thread 1796628150.324099** (D11)

## Self-review
- Spec coverage: Q1 T1; Q2 T2+T3; Q3 T4+T5+T7; Q4 T6; G1 T3; G2 T1; G3 T4; G4 T3; G5 T7; G6 T4; G7 T4 (added: v1 live pull would overwrite a full replica with a partial list, so replica gets its own dir; deviates from design Q2 "existing cache file" wording).
- Types: `SessionSummary.snippet/synced_at` defined T1, used T2-T4; `defaultReplicaDir` T3 used T4/T5.
- Embeddings excluded per [Q1]; no UI.
- Round-6 closure: R6-F1 suffix appended AFTER truncateText in formatSessionRow/Simple (Global Constraints output rule + T4 Files), RED tests with 150-char title non-full (T4 Step 1) cover D4. Cite [U2] [G3].
- Round-5 closure: R5-F1 `json.ts::formatSessionsJson`, `text.ts::formatSessionRow/formatSessionRowSimple`, `list.ts::runListCommand` added to File Structure + T2/T4 Files, rule "emit snippet/synced_at only when set" (Global Constraints) + RED tests in `test/formatters-snippet.test.ts`; R5-F2 snippets.json prune-on-save rule + T2 test. Cite-strip: all cite [U1]/[U2].
- Round-4 closure: R4-F1 T7 `oas-hosts-config.sh` provisions `hosts:` on main4 and main2 (source `~/.config/oas/config.yaml` via `loadConfig`), idempotent, tests, C23/C24/D16/S5; R4-F2 Global Constraint + UI row + T3 test + C25 pin one `unreachable` text for all pull failures. Cite-strip: all cite [U1-goal]/[U2].
- Round-3 closure: R3-F1 T3 syncHost re-reads replica via readReplica, `replica not written` line + test, C21/D15; R3-F2 T3/T5 `unreachable, no replica yet` line + tests + exit 1, C20/D15, UI rows; R3-F3 T2 newest-`updated_at`-first cap order + test, C22. Cite-strip: all cite [U2].
- Round-2 closure: R2-F1 T7 PATH in cron line + abs bun + log file, C18/D14 env -i test; R2-F2 T7 `flock -n -E 0` (test matches), mkdir -p 0700 in schedule script, C19/D14. UI plan heading tidied. Cite-strip: all cite [U2]/[G5].
- Round-1 closure: R1-F1 T3 warn-on-missing-key; R1-F2 T2 cap + per-batch save, C16/D13; R1-F3 T4 apply time flags, reject parent flags, C14/C15/D12; R1-F4 T2 atomic 0600 + T7 flock, C17; R1-F5 Global Constraints size/split + NO SPLIT line; R1-F6 UI copy rewritten. Cite-strip: every added item cites [U2] or [G1]/[U1-goal]; nothing uncited added.

## spb-gotcha-and-strip-loop
| round | plan SHA | gotcha (open/closed) | tech-lead (open/closed) | strip [OEn] removed | (a) | (b) | @V session + verdict |
|---|---|---|---|---|---|---|---|
| 1 | 5b4cca2 | 5 open / 0 | 1 open / 0 | 0 | FAIL | n/a | verifier-inline (no session id) CONTINUE |
| 2 | e1c9c63 | R1-F1..F4,F6 closed; 0 new | R1-F5 closed; 2 new open (R2-F1 cron PATH has no bun, R2-F2 flock lock dir + exit code) | 0 | FAIL | n/a | verifier-inline (no session id) CONTINUE |
| 3 | 8f44e51 | R2-F1, R2-F2 closed; 2 new open (R3-F1 sync prints `synced N rows` though pullHost swallows writeCache failure, so replica may not exist; R3-F2 unreachable with NO prior replica has no line/test, C6 covers only old-kept) | 0 new block/should; 1 nit open (R3-F3 snippet cap order unspecified, must be newest-first) | 0 | FAIL (R3-F1, R3-F2) | n/a | verifier-subagent (no session id) CONTINUE |
| 4 | 49d5d85 | R3-F1..F3 closed; 1 new open (R4-F1 neither box has `hosts:` config: main2 `~/.config/oas/config.yaml` has no `hosts:`, main4 has no global config, so `oas sync` prints `no hosts configured` and D2/D14/S5 cannot pass; no task provisions it) | 0 new block/should; 1 nit (R4-F2 sync failure line says `unreachable` for non-255 errors e.g. remote exit 127/timeout; pin text) | 0 | FAIL (R4-F1) | n/a | verifier-subagent (no session id) CONTINUE |
| 5 | 4017765 | R4-F1, R4-F2 closed; 1 new open (R5-F1 `formatSessionsJson` at `src/cli/formatters/json.ts:83-96` whitelists keys and drops `snippet`/`synced_at`; T2 `--with-snippet` JSON, replica snippets, D4 snippet search and the `(synced <age> ago)` text suffix need edits to `json.ts`, `text.ts::formatSessionRow/formatSessionRowSimple` and `src/cli/list.ts`, none listed in any Task Files or File Structure) | 0 block/should; 1 nit (R5-F2 `snippets.json` key includes `updated_at`, old keys never pruned, file grows unbounded; prune keys absent from current rows on save) | 0 | FAIL (R5-F1) | n/a | verifier-subagent (no session id) CONTINUE |
| 6 | ffd63d6 | R5-F1, R5-F2 closed (formatters/list.ts now in File Structure + T2/T4); 1 new open (R6-F1 `formatSessionRow` ends with `truncateText(row, 100)` (`text.ts:51-69`, non-`--full`); T4 appends ` (synced <age> ago)` with no order rule, so for any title longer than ~60 chars the suffix is cut to `...` and D4 `each row text-suffixed` fails live; fix: append suffix AFTER truncation in `formatSessionRow`, add RED test with a 150-char title + non-full) | 0 block/should; 0 nit | 0 | FAIL (R6-F1) | n/a | verifier-subagent (no session id) CONTINUE |
| 7 | 09935df | R6-F1 closed (suffix after `truncateText` in `formatSessionRow`; `formatSessionRowSimple` has no truncation, so suffix order moot there); 0 new | 0 block/should; 1 nit (R7-N1 T3 Consumes says `readReplica` defined in T4 Produces but T3 Step 3 implements it; ownership = T3, harmless) | 0 | PASS | PASS | verifier-subagent (no session id) EXIT |

Round 1 findings R1-F1..R1-F6 closed in body (see Self-review "Round-1 closure").

## SCAFFOLD CONTRACT (lock gate; ONLY shared brief for RED and GREEN)

Scaffold owner wrote 100% of the seam surface below. Stub body = `throw new Error('NOT_IMPLEMENTED: oas-index-sync <name>')` (shell scripts: stderr `NOT_IMPLEMENTED: oas-index-sync <name>`, exit 70). No DB, no route, no FE in this plan (CLI only): the seam = types, message strings, module signatures, bin flags. Rules: RED edits tests only (never `src/`, `bin/`, `ops/`); GREEN edits non-test files only (never RED tests); contract gap -> STOP + report to lead (no guessing). Line numbers below are at lock SHA.

### S0. Already final in scaffold (do not change; GREEN uses as is)
| file::symbol | final shape | cite |
|---|---|---|
| `src/core/types.ts::SessionSummary` | + `snippet?: string`, `synced_at?: string` | T1 [U2] |
| `src/core/hosts.ts::hostMsg.synced(name, rows, seconds)` | `<name>: synced <rows> rows in <seconds>s` | T3 [U2] |
| `hostMsg.syncFailed(name, ts)` | `host <name>: unreachable, replica from <ts> kept` | T3 C6/C25 |
| `hostMsg.noReplicaYet(name)` | `host <name>: unreachable, no replica yet` | T3 C20 |
| `hostMsg.notWritten(name)` | `host <name>: replica not written, sync failed` | T3 C21 |
| `hostMsg.noSnippetSupport(name)` | `host <name>: update oas there for text search; synced titles only` | T3 [G4] |
| `hostMsg.notSynced(name)` | `host <name>: not synced yet, run oas sync` | T4 C4 |
| `hostMsg.replicaNeedsLive(flag)` | `<flag> needs live data, add --fresh` (`flag` WITH leading `--`) | T4 C15 |
| `hostMsg.bodyNotSynced(host)` | `session body lives on <host>, not synced (host unreachable)` | T6 C7 |
| `hostMsg.noHosts()` | `no hosts configured` | T5 |
| `src/cli/list.ts::ListOptions.decorate?` | `(rows: SessionSummary[]) => Promise<SessionSummary[]>` (type only; NOT yet called) | T2 |
| `src/cli/formatters/text.ts::formatSessionRowSimple` | param type gains `synced_at?: string` (type only) | T4 |
| `bin/oas` `BOOLEAN_FLAGS` | + `with-snippet`, `fresh` | T2/T4 |
| `bin/oas` main() `command === "sync"` (line 1168) | parses `--host`, calls `runSync(loadConfig(), {host})`, writes stdout/stderr, exits with `exitCode` | T5 |
| `test/helpers/run-cli.ts::makeFakeSsh` | + mode `exit127` (stderr `bash: oas: command not found`, exit 127). Timeout 124 = mode `hang` + small `timeout_s`; non-JSON = `garbage` | T3 C25 |
| `ops/deploy/oas-sync-schedule.sh`, `ops/deploy/oas-hosts-config.sh` | executable shells, exit 70 NOT_IMPLEMENTED | T7 |

### S1. `src/core/snippet.ts` (T1 [U2] [G2], T2 [U2] [G4])
- `SNIPPET_MAX = 500`, `SNIPPET_CAP = 200`, `SNIPPET_BATCH = 8`, `SNIPPET_FILE_MODE = 0o600`, `SNIPPET_DIR_MODE = 0o700` (final values).
- `defaultSnippetCachePath(): string` = `<XDG_CACHE_HOME|~/.cache>/oas/snippets.json` (implemented).
- `redactSecrets(text: string): string` (STUB). Replaces `ghp_`+36, `sk-...`, `xox[bp]-...`, `Bearer <token>`, `AKIA...` tokens with a placeholder (GREEN picks `[REDACTED]`; RED asserts only absence of the secret + non-secret text unchanged). One regex-list constant. Tests: T1 names in plan.
- `buildSnippet(messages: SessionMessage[]): string` (STUB). First user text + last assistant text, text parts only (`part.type === "text"`; skip tool/reasoning), passed through `redactSecrets`, length <= 500; `""` when no user text.
- `attachSnippets(rows, load, cachePath, opts?: {cap?: number}): Promise<SessionSummary[]>` (STUB). Behavior = plan T2 Interfaces: key `agent:alias:id:updated_at`; cache hit -> no `load`; new rows sorted `updated_at` desc then cap (default `SNIPPET_CAP`); rows over cap or whose `load` throws/rejects get `snippet: ""`; batches of 8 concurrent loads, atomic save (temp + rename, file 0600, dir 0700, no temp left) after EVERY batch; saved cache keeps only keys of current `rows`; returns rows in INPUT order; two concurrent calls leave valid JSON.
- GREEN call sites: `bin/oas:642 handleListNewCommand` -> when `parsed.options["with-snippet"] === true` pass `decorate: (rows) => attachSnippets(rows, (r) => <adapter getSessionDetail(r.id, {}) messages via createDetailService(config) (bin/oas:255-267), agent/alias from the row>, defaultSnippetCachePath())` to `runListCommand`. Wire in the LOCAL list path only (time-flag path `handleSessionsCommand` stays untouched; sync never sends time flags). `src/cli/list.ts::runListCommand`: after the roots/sub/children filters and BEFORE the empty-check/formatting (line ~96-118) call `options.decorate` once on `sessions`; unset = untouched. `src/cli/formatters/json.ts::formatSessionsJson` (line 83): add `...(session.snippet !== undefined ? { snippet: session.snippet } : {})` and same for `synced_at`; unset = byte-identical to v1.
- RED extends/creates: NEW `test/index-snippet.test.ts` (T1), NEW `test/index-list.test.ts` + NEW `test/formatters-snippet.test.ts` (T2, T4 formatter cases). EXISTING `test/formatters/json.test.ts` must stay green unchanged.

### S2. `src/core/index-sync.ts` (T3 [U2] [G1] [G4], T4 [U2] [G3] [G6] [G7])
- `REPLICA_UNSUPPORTED_FLAGS = ["roots-only","sub-only","children-of"] as const` (final).
- `interface SyncResult {host: string; ok: boolean; line: string; rows?: number}` (final). `line` = exact stdout for the host; may hold 2 lines joined by `\n` (no trailing `\n`).
- `interface ReplicaQuery {q?, text?, agent?, alias?: string; sinceMs?, untilMs?: number}` (final).
- `defaultReplicaDir(): string` = `<XDG_CACHE_HOME|~/.cache>/oas/index` (implemented).
- `readReplica(host: string, dir?: string): {rows: SessionSummary[]; ts: string} | null` (STUB, T3 owns). Same file shape as `readCache`: `{ts, rows}`; file name `<host sanitized like cachePath>.json` (writeCache naming). null when absent/invalid. Rows returned as stored (host set; no `synced_at` stored).
- `filterReplicaRows(rows, query: ReplicaQuery): SessionSummary[]` (STUB). `q`/`text`: case-insensitive substring over id, title, agent, alias, snippet (missing snippet = `""`); regex chars literal; `agent`/`alias` exact; `sinceMs/untilMs` inclusive on `Date.parse(updated_at)`; order preserved.
- `replicaUnsupportedFlag(options: Record<string, unknown>): string | null` (STUB). `options` = parsed-options keys without dashes; returns `"--roots-only"` etc. (first present in `REPLICA_UNSUPPORTED_FLAGS` order, key present and not `undefined`/`false`) else null.
- `ageText(ts: string, now?: number): string` (STUB). `<1h` -> `<N>m`, `<24h` -> `<N>h`, else `<N>d`; floored; negative age -> `0m`.
- `syncHost(host: HostEntry, opts?: PullOpts): Promise<SyncResult>` (STUB). Algorithm = plan T3 Step 3: `start = Date.now()`; `pullHost(host, ["session","list"], ["--format","json","--limit","0","--with-snippet"], {...opts, cacheDir: opts?.cacheDir ?? defaultReplicaDir()})`; pull `ok:false` -> `cache` present ? `{ok:false, line: hostMsg.syncFailed(name, cache.ts)}` : `{ok:false, line: hostMsg.noReplicaYet(name)}` (identical for 255/127/non-JSON/124); pull ok -> `readReplica(name, dir)`; null or `Date.parse(ts) < start` -> `{ok:false, line: hostMsg.notWritten(name)}` (no `synced` text); else rows >0 and none has own `snippet` key -> `line = synced + "\n" + hostMsg.noSnippetSupport(name)`; ok true, `rows` = count, `seconds` = elapsed rounded to 1 decimal. Never throws; detail goes to stderr from `pullHost`/`runRemote` unchanged.
- `syncHosts(hosts, opts?): Promise<SyncResult[]>` (STUB). `Promise.all` order-preserving, each wrapped so a throw becomes `{ok:false, line: hostMsg.notWritten(name)}`.
- GREEN call sites: `src/cli/multi-host.ts::runSync` (line ~213, STUB, T5) = `selectHosts(config, opts.host)` (unknown host -> exit 1, stderr `hostMsg.unknownHost`, same as runMultiHost), `hosts` empty -> stdout `hostMsg.noHosts()+"\n"` exit 0 (when `--host local` also hosts empty), else `syncHosts` -> stdout = lines joined `\n` + `\n`, exit 1 if any `ok:false` else 0. Never includes local rows.
- RED creates NEW `test/index-sync.test.ts` (T3, T5). Uses existing `setupMultiHost` + `makeFakeSsh` (+ `exit127`) + `hostRow(id, ts, {snippet})`.

### S3. List/search read from replica (T4) `src/cli/multi-host.ts::runMultiHost` (line ~164)
- `RunMultiHostOpts` (final, exported): `{host?, format?, limit?, fresh?: boolean, filter?: ReplicaQuery, replicaDir?: string}`; `runMultiHost(sub, args, config, opts?: RunMultiHostOpts)` (signature final; body still v1).
- GREEN behavior: `opts.fresh === true` -> current body UNCHANGED (v1 live pull, writes the v1 cache dir, never touches the replica dir). Else: reject first present `replicaUnsupportedFlag` (derive from `args` tokens `--roots-only|--sub-only|--children-of`) -> exit 1, stderr `hostMsg.replicaNeedsLive(flag)+"\n"`, stdout empty; local rows via `localRows` (existing, unchanged; `--fresh`/`--with-snippet` must be stripped from the args forwarded to the local spawn only if they break it: they do not, they are BOOLEAN_FLAGS); per selected host `readReplica(host.name, opts.replicaDir ?? defaultReplicaDir())` -> `filterReplicaRows(rows, opts.filter ?? {})` -> rows tagged `host: name`, `synced_at: ts`; missing replica -> stderr `hostMsg.notSynced(name)`, no rows, exit 0; feed to `mergeRows(local.rows, results (ok:true), limit)` (sorted `updated_at` desc, `limit` applied after merge; 0/undefined = all); ZERO ssh spawns. `--host <remote>` -> `includeLocal:false` (selectHosts, existing). `--local-only` / `OAS_NO_HOSTS` never reach here (bin/oas gate, existing).
- Text rows: `formatSessionRow`/`formatSessionRowSimple` (`src/cli/formatters/text.ts:51`, `:364`) append ` (synced ${ageText(synced_at)} ago)` ONLY when `synced_at` is set, AFTER `truncateText(row, 100)` in `formatSessionRow` (line 66; build `row` -> truncate -> append suffix); `formatSessionRowSimple` has no truncation. Unset = byte-identical to v1. JSON rows keep `snippet` and `synced_at` through `formatSessionsJson`.
- GREEN bin call sites: `bin/oas:1081` (list, `runMultiHost(["session","list"], ...)`) and `bin/oas:619` (search): pass `fresh: parsed.options["fresh"] === true`, `filter: {q, text, agent, alias, sinceMs, untilMs}` built from `parsed.options` (`--q`, `--text`, `--agent`, `--alias`; `--last`/`--since`/`--until` via the EXISTING time parser used by `handleSessionsCommand`, `src/cli/utils/time-parser.ts`). `bin/oas:1073` multi-host gate unchanged. Help text: add `oas sync`, `--fresh`, `--with-snippet` near `bin/oas:849`.
- DEFECT RESOLVED BY LEAD-LEVEL DECISION (plan said hosts-* tests stay unchanged): existing `test/hosts-cli.test.ts` default `session list|search` cases expect live ssh pulls and WILL fail once the default is the replica. RED MUST edit those cases to pass `--fresh` (v1 semantics preserved) and keep every assertion otherwise identical; this is the ONLY allowed edit of existing hosts-* tests. `test/hosts-core.test.ts`, `hosts-config`, `hosts-format`, `hosts-deploy-script` stay byte-identical.
- RED extends/creates: NEW `test/index-list.test.ts`, NEW `test/formatters-snippet.test.ts` (T4 names in plan); EDIT existing `test/hosts-cli.test.ts` (`--fresh` only).

### S4. Body-not-synced (T6) `src/cli/multi-host.ts::runRemoteSession` (line 230)
- Final message `hostMsg.bodyNotSynced(host)`. GREEN: `const r = await runRemote(...)`; `r.exitCode === 255 || r.exitCode === 124` -> `{stdout: "", stderr: hostMsg.bodyNotSynced(hostName)+"\n", exitCode: 1}`; else return `r` verbatim (real remote errors pass through unchanged).
- RED extends EXISTING `test/hosts-read.test.ts` (new cases only; fake ssh `down` = 255, `hang` + short `timeout_s` = 124).

### S5. Deploy scripts (T7 [G5] [U1-goal])
- `ops/deploy/oas-hosts-config.sh [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS` and `ops/deploy/oas-sync-schedule.sh [ssh-host]`: behavior = plan T7 Interfaces + Global Constraints (cron line, flock `-n -E 0`, PATH with abs bun dir, `>>$HOME/.cache/oas/sync.log 2>&1`, `# oas-sync`; managed `# oas-hosts begin/end` block, `hosts:` outside block -> untouched + message `hosts: already configured, left untouched`, exit 0; missing `--peer-oas` -> exit 1, no write). Env for `oas-host.sh`: `OAS_PEER_SSH_MAIN4`, `OAS_PEER_OAS_MAIN4` (fail loud if unset).
- GREEN call sites: `ops/deploy/oas-host.sh` after the sha check (after line ~37, `echo "sha ok: $sha"`): hosts-config for local (peer = `$host`, its ssh = `$host`, its oas = `$abs_path`) and remote (`--ssh "$host"`, peer main4 from the env vars), then `oas-sync-schedule.sh` local and `oas-sync-schedule.sh "$host"`. NOT wired in scaffold because the existing `test/hosts-deploy-script.test.ts` runs `oas-host.sh` and would hit the exit-70 stubs. GREEN wires AND must keep `test/hosts-deploy-script.test.ts` green (RED adds env/shim support in the NEW `test/index-deploy.test.ts`; if the old test needs new env vars to pass after wiring, RED may add them to that old test's env block only).
- RED creates NEW `test/index-deploy.test.ts` (T7 names in plan; PATH shims for `crontab` + `ssh`).

### S6. Docs (T8) `README.md`, `CHANGELOG.md`
- GREEN writes them. RED extends EXISTING `test/hosts-docs.test.ts` with asserts: README contains `oas sync`, `--fresh`, `# oas-sync`, and the phrase `body lives on`.

### S7. Existing-suite status at lock (base failures, not ours)
12 pre-existing failures (GAP 9b show-alias 2, GAP 11 project-scope 6, session-list-routing Zone 3, buildForkChain circular 3). Scaffold adds 0 new failures; typecheck exit 0; no lint script in this repo.

### S8. Finish step (lead rule)
RED/GREEN lanes never push/PR/merge. The integrator/finish step only: push `feat/index-sync`, `gh pr create` (body ends `🤖 Generated with [Claude Code](https://claude.com/claude-code)`), wait CI green, `gh pr merge --merge`, `git -C /data/c4t/dev/bhd/open-agent-sessions pull --ff-only`. No deploy script by lanes; lead deploys.
