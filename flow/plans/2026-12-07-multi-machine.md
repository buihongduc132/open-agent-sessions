# OAS multi-machine (pull over ssh) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development (recommended) or superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Worktree:** /data/c4t/dev/worktrees/oas-multi-machine · **Branch:** feat/multi-machine · **Base:** main@5341025

**Goal:** `oas session list|read|detail|search` show sessions of every configured machine, tagged `host`, filter `--host`. [U1] "make oas to have the multiple machine feat (like atuin)"

**Architecture:** Each box lists the OTHER boxes in config (`hosts:`). At query time oas runs `oas ... --local-only --format json` on each host over `ssh` (BatchMode, parallel, per-host timeout), merges rows tagged with `host`, falls back to a per-host metadata cache when a box is down. Bodies are read on demand with the same ssh passthrough. No server, no sync, no backup. [U1]

**Tech Stack:** Bun + TypeScript, `bun test`, bash (deploy script), ssh over tailnet.

**Spec:** `flow/plans/2026-12-07-multi-machine.design.md` (APPROVED 2026-12-07) · Intention: `flow/intentions/2026-12-07-multi-machine.md` ([U1] only; goal words "implement them completely and also deployed and post progress into that slack channel" are the delivery scope, cited as [U1-goal]).

Cite key: [U1] = "make oas to have the multiple machine feat (like atuin)". [U1-goal] = "implement them completely and also deployed and post progress into that slack channel". [Gn] = design Gotcha n. [En] = design Evidence n.

## Global Constraints
- ssh flags exactly `-o BatchMode=yes -o ConnectTimeout=5`; every remote call passes `--local-only` (no fan-out loop) [G1] [U1]
- Remote path comes from `hosts[].oas`, absolute, never bare `oas` when set [G2] [E8] [U1]
- Row identity `(host, agent, alias, id)`; no cross-host dedupe [G3] [U1]
- `--limit N` is forwarded unchanged to each remote call (top-N per host is a superset of global top-N) AND re-applied after merge [G4] [U1]
- Defaults: per-host timeout 120 s (`timeout_s` overrides); `--limit` applied AFTER merge, sorted `updated_at` desc [G4] [U1]
- stdout JSON stays a plain array; every skipped host named on stderr; exit 0 [G5] [G7] [U1]
- Cache `~/.cache/oas/hosts/<name>.json`, mode 0600, metadata only; stale rows carry `stale:true` and text suffix `(stale)` [G8] [G10] [U1]
- `OAS_NO_HOSTS=1` and `--local-only` ignore `hosts:` [U1]
- No new dependency, no server, no credential stored by oas [U1]
- Repo rules: `.venv`-free; tests `bun test`; RED tests committed first (AGENTS.md TDD); never touch the diverged main2 checkout or `~/.local/bin/oas` [E7]

## DoD
Binary checks, user-observable [U1] [U1-goal]:
- [ ] D1: `bun test` full suite exit 0 in the worktree, including all `test/hosts-*.test.ts` [U1]
- [ ] D2: on main4 `oas session list --format json --limit 0` has rows with `"host":"main2"` AND `"host":"main4"` [U1]
- [ ] D3: `oas session list --host main2 --format json` contains only `main2` rows; `--host local` only `main4`; `--local-only` only `main4` [U1]
- [ ] D4: `oas session read <main2 id> --host main2` prints a transcript [U1]
- [ ] D5: temp config with a wrong ssh name: exit 0, stderr names the host, local rows present, JSON still parses [U1] [G7]
- [ ] D6: same temp config with cache from a prior good pull: rows `stale:true`, stderr `host <name>: unreachable, showing cache from <ts>` [U1] [G8]
- [ ] D7: `oas --version` on main2 `~/.oas/bin/oas` equals the merged `main` SHA [G9] [U1-goal]
- [ ] D8: main2 `oas session list --format json --limit 0` contains `"host":"main4"` rows (reverse direction) [U1]
- [ ] D9: Slack thread 1796628150.324099 has a progress post with D2/D4/D5 results, posted only after verifier PASS + merge + deploy [U1-goal]
- [ ] D10: `README.md` has a multi-machine section with a config example [U1]

## User stories
- S1: As a user on main4, I list sessions and see main2's too, each tagged with its machine, so I find any agent session without logging into main2. [U1] -> D2, D8
- S2: As a user, I narrow to one machine with `--host main2`, so I browse only that box. [U1] -> D3
- S3: As a user, I open a main2 session from main4 with `read --host main2`, so I read the transcript in place. [U1] -> D4
- S4: As a user, when main2 is off, I still get my local list plus cached main2 rows marked stale, so one dead box never blocks me. [U1] -> D5, D6
- S5: As the owner, I enrol a new machine with one `hosts:` entry and one deploy script run, so adding boxes is cheap. [U1-goal] -> D7
- S6: As the owner, I see progress posted to the Slack thread after deploy, so I know it is live. [U1-goal] -> D9

## Cases
Worst first; each maps to a DoD check [U1]:
| # | Case | Expected | DoD | Task |
|---|---|---|---|---|
| C1 | Query text has `'; touch /tmp/x #` (shell injection into remote) | argv single-quoted, file not created [G6] | D1 | T2 |
| C2 | Remote also has `hosts:` (A->B->A loop) | argv carries `--local-only` [G1] | D1 | T2 |
| C3 | Host hangs (remote scan 90 s [E9]) | others returned first; timeout then cache/skip [G4] | D1, D5 | T2 |
| C4 | Remote prints non-JSON (warning on stdout, old oas) | stderr line exactly `host main2: remote oas returned non-JSON output`, local rows intact, exit 0 [G5] | D1, D5 | T2 |
| C5 | Host unreachable | stderr names host, exit 0, JSON plain array [G7] | D5 | T2, T3 |
| C6 | Stale cache shown as live | `stale:true` + suffix `(stale)` + ts [G8] | D6 | T2, T3 |
| C7 | Same id on 2 hosts | 2 rows, host differs [G3] | D1 | T2 |
| C8 | Non-interactive ssh PATH lacks oas [E8] | `oas:` absolute path used [G2] | D1, D4 | T2, T6 |
| C9 | Config: duplicate host name, name `local`, own name, empty `ssh`/`oas` | validation error naming the entry | D1 | T1 |
| C10 | `read <id>` without `--host`, id only remote | `id not on local; try --host main2`, exit 1 [design Identity] | D1 | T4 |
| C11 | `--limit 5` with 3 hosts | 5 newest across hosts, not 5 per host | D1 | T2, T3 |
| C12 | `--host` unknown name | error listing configured host names, exit 1 | D1 | T3 |
| C13 | No `hosts:` configured / `OAS_NO_HOSTS=1` | output byte-identical to today (no `host` field) | D1 | T3 |
| C14 | Cache file permissions | 0600 [G10] | D1 | T2 |
| C15 | Remote oas missing/old (diverged checkout [E7]) | host error, never silent drop [G9] | D5, D7 | T2, T6 |

## Review Focus
Failure modes the design implies; each has its pinning test in the owning task [U1]:
1. Empty `hosts: []` or key absent: today's behaviour unchanged, no `host` field in JSON (T3 test `no hosts => legacy json shape`).
2. All hosts down and no cache: local rows only, one stderr line per host, exit 0 (T2 test `all-down-no-cache`).
3. Title containing newline/quotes/emoji survives remote JSON round trip and text render (T3 test `unicode-title-roundtrip`).
4. `--format text` + stale rows: `(stale)` suffix, no ANSI break (T3 test `text-stale-suffix`).
5. Remote exits non-zero with valid JSON on stdout (partial adapter failure): rows kept, warning on stderr (T2 test `nonzero-exit-valid-json`).

## Reuse table (spb-dry) [U1]
Searched: `host|ssh` over `src bin` on base main@5341025 (only `src/cli/search.ts` unrelated hit); worktrees last 3 days: `git worktree list` shows only main + this one (other `oas-*` dirs are 2026-11, not registered); remote branches touched in 3 days: none relevant (`dashboard` design is doc-only, depends on this plan).
| Task | Rule | Hit | Decision | Why |
|---|---|---|---|---|
| T1 | hosts config | `src/config/validate.ts::validateConfig`, `src/config/types.ts::Config` | EXTEND | add optional keys beside `agents` |
| T1 | host field | `src/core/types.ts::SessionSummary` | EXTEND | additive optional `host?` |
| T2 | remote pull + cache + merge | none (no ssh/cache code) | ADD `src/core/hosts.ts` | one module, one responsibility |
| T3 | local rows | `bin/oas::handleSessionListSubcommand`, `src/cli/formatters/json.ts::formatSessionsJson`, `text.ts::formatSessionRow` | EXTEND | local rows come from self-spawn `--local-only`, so list/sessions/search paths and filters are reused, not copied |
| T4 | read/detail passthrough | `bin/oas::handleReadCommand/handleDetailCommand`, `hosts.ts::runRemote` | REUSE runRemote | same ssh runner as list |
| T6 | install | `scripts/install.sh` | REUSE | called with `OAS_INSTALL_DIR/OAS_BIN_DIR` env |

## File Structure
- ADD `src/core/hosts.ts` (+ `test/hosts-core.test.ts`): ssh quoting, remote argv, runner, cache, merge. Only file that spawns ssh.
- ADD `test/helpers/fake-ssh.ts`: writes an executable `ssh` shim into a temp dir for PATH injection (records argv to a file; behaviour via env `FAKE_SSH_MODE=ok|hang|garbage|exit1|down`).
- EDIT `src/config/types.ts`, `src/config/validate.ts`, `src/core/types.ts`, `src/cli/formatters/json.ts`, `src/cli/formatters/text.ts`, `bin/oas`, `README.md`, `oas.config.yaml`.
- ADD `ops/deploy/oas-host.sh`.

## Tasks (order = dependency order)
Execution note (spb Override 7): T1 is the SCAFFOLD (final signatures, committed); then per task RED tests are committed and verified FAIL before GREEN. T2 and T6 are independent after T1 and may run in parallel lanes.

### Task 1: Config + data model scaffold
**Files:**
- Modify: `src/config/types.ts` (`Config`), `src/config/validate.ts` (`validateConfig`), `src/core/types.ts` (`SessionSummary`)
- Test: `test/hosts-config.test.ts`

**Interfaces:**
- Produces: `interface HostEntry { name: string; ssh: string; oas: string; enabled: boolean; timeout_s: number }`; `Config.hosts?: HostEntry[]`; `Config.host_name?: string`; `SessionSummary.host?: string`; `SessionSummary.stale?: boolean`.

- [ ] **Step 1: Write failing tests** (C9) in `test/hosts-config.test.ts`: `parses hosts with defaults` (enabled true, timeout_s 120), `rejects duplicate host name`, `rejects name "local"`, `rejects name equal to host_name`, `rejects empty ssh`, `rejects empty oas`, `absent hosts => Config.hosts undefined`. [U1]
- [ ] **Step 2:** Run `cd /data/c4t/dev/worktrees/oas-multi-machine && bun test test/hosts-config.test.ts` -> FAIL (no `hosts` handling).
- [ ] **Step 3: EXTEND `validateConfig(raw): Config`** to read optional `hosts` list + `host_name`; error text names `hosts[i]`. `HostEntry.oas` is required (G2). [G2] [U1]
- [ ] **Step 4:** Rerun -> PASS; run `bun test test/config.test.ts` -> PASS (no regression).
- [ ] **Step 5: Commit** `feat(config): hosts + host_name`.

### Task 2: Host pull core (`src/core/hosts.ts`)
**Files:**
- Create: `src/core/hosts.ts`, `test/helpers/fake-ssh.ts`
- Test: `test/hosts-core.test.ts`

**Interfaces:**
- Consumes: `HostEntry`, `SessionSummary` (T1).
- Produces:
  - `shellQuote(arg: string): string` (POSIX single-quote escaper)
  - `buildRemoteCommand(host: HostEntry, sub: string[], args: string[]): string[]` returns ssh argv: `["ssh","-o","BatchMode=yes","-o","ConnectTimeout=5",host.ssh, "<quoted oas> <sub...> --local-only <args...>"]`
  - `type HostResult = { host: string; ok: true; rows: SessionSummary[] } | { host: string; ok: false; error: string; cache?: { rows: SessionSummary[]; ts: string } }`
  - `pullHost(host: HostEntry, sub: string[], args: string[], opts?: { cacheDir?: string; sshBin?: string }): Promise<HostResult>`
  - `pullHosts(hosts: HostEntry[], sub, args, opts?): Promise<HostResult[]>` (parallel, one slow host never delays others' results being collected)
  - `mergeRows(local: SessionSummary[], results: HostResult[], limit?: number): { rows: SessionSummary[]; warnings: string[] }`
  - `runRemote(host: HostEntry, sub: string[], args: string[], opts?): Promise<{ exitCode: number; stdout: string; stderr: string }>` (raw passthrough, used by T4)
  - `readCache(name, dir?) / writeCache(name, rows, dir?)` (file mode 0600, dir 0700)

- [ ] **Step 1: Write failing tests** with the fake ssh shim: `quote escapes ' ; $() and newline` (C1, run real `sh -c` on the quoted string and assert the file `/tmp/oas-x-<rand>` is NOT created); `remote argv contains --local-only and absolute oas path` (C2, C8); `same id on two hosts => two rows` (C7); `merge sorts updated_at desc then limits` (C11); `remote argv carries the user --limit unchanged` (C11); `hang => returns after timeout_s with cache or warning` (C3, use `timeout_s: 1`); `garbage stdout => ok:false error exactly "main2: remote oas returned non-JSON output"` (C4); `down => warning "host main2: unreachable"` and `all-down-no-cache` (Review Focus 2); `down + cache => rows stale:true and warning "host main2: unreachable, showing cache from <ts>"` (C5, C6); `nonzero-exit-valid-json keeps rows + warning` (Review Focus 5); `cache file mode 0600` (C14); `successful pull writes cache`. [G1-G10] [U1]
- [ ] **Step 2:** Run `bun test test/hosts-core.test.ts` -> FAIL (module missing).
- [ ] **Step 3: ADD `pullHost`/`runRemote` in `src/core/hosts.ts`.** Use `Bun.spawn` with `stdin: "ignore"`, kill on timeout; parse stdout only; rows tagged `host: host.name`; stderr captured separately and surfaced only on failure. `mergeRows` tags nothing (callers tag local), never dedupes. Searched base + worktrees: no existing code (reuse table). [U1]
- [ ] **Step 4:** Rerun -> PASS.
- [ ] **Step 5: Commit** `feat(core): ssh host pull, cache, merge`.

### Task 3: CLI `list` + `search` fan-out, `--host`, `--local-only`, `--version`
**Files:**
- Modify: `bin/oas` (`handleSessionListSubcommand`, search branch of `handleSessionCommand`, help text ~lines 720-770, `main` for `--version`), `src/cli/formatters/json.ts::formatSessionsJson` (emit `host`, `stale` only when set), `src/cli/formatters/text.ts::formatSessionRow` (prefix `host:` tag only when `session.host` set; suffix `(stale)`)
- Test: `test/hosts-cli.test.ts`, `test/hosts-format.test.ts`

**Interfaces:**
- Consumes: `pullHosts`, `mergeRows` (T2), `Config.hosts`/`host_name` (T1).
- Produces: flags `--host <name|local|all>`, `--local-only`; env `OAS_NO_HOSTS=1`; `oas --version` prints `<package.json version> <git short sha>`; helper in `bin/oas`: `async function runMultiHost(sub: string[], args: string[], config: Config): Promise<{ stdout: string; stderr: string; exitCode: number }>` (local rows obtained by spawning `process.execPath bin/oas <sub> <args> --local-only --format json`, so local and remote share one code path).

- [ ] **Step 1: Write failing tests** via `test/helpers/run-cli.ts` + fake ssh on PATH + temp config: `no hosts => legacy json shape` (C13, Review Focus 1, compare to snapshot of `--local-only`); `list merges local+main2 tagged` (D2); `--host main2 only main2`, `--host local only local`, `--local-only only local` (D3); `--host nope => exit 1, error lists "main2"` (C12); `--limit 5 across hosts: remote argv records --limit 5 AND stdout has exactly 5 rows, newest across hosts` (C11); `unicode-title-roundtrip` (Review Focus 3); `text mode shows host tag, (stale) suffix` (Review Focus 4); `stderr names failing host, exit 0, stdout parses as JSON array` (C5, D5); `search merges hosts the same way` ; `--version prints version and sha`. Remote calls assert `--local-only` in recorded argv. [U1]
- [ ] **Step 2:** Run `bun test test/hosts-cli.test.ts test/hosts-format.test.ts` -> FAIL.
- [ ] **Step 3: EXTEND `handleSessionListSubcommand` and the `search` case:** when `config.hosts` has enabled entries AND not `--local-only` AND no `OAS_NO_HOSTS`, call `runMultiHost`; else existing path untouched. Local host name = `config.host_name ?? os.hostname()`. `--host X` limits to that host (X = `local` skips ssh). Text render reuses `formatSessionRow`. Help text lists the 2 flags and the env var. [G3] [G7] [U1]
- [ ] **Step 4:** Rerun both test files plus `bun test test/cli-session-list-routing.test.ts test/cli-list.test.ts test/cli-gap10-list-format.test.ts` -> PASS.
- [ ] **Step 5: Commit** `feat(cli): multi-host list/search, --host, --local-only, --version`.

### Task 4: `read` / `detail` with `--host`
**Files:**
- Modify: `bin/oas` (`handleReadCommand`, `handleDetailCommand`, help text)
- Test: `test/hosts-read.test.ts`

**Interfaces:**
- Consumes: `runRemote(host, sub, args)` (T2); `HostEntry` lookup by name from config.
- Produces: `--host <name>` on `read` and `detail` forwards `session read|detail <args minus --host> --local-only` over ssh and streams stdout/stderr/exit code through.

- [ ] **Step 1: Write failing tests** with fake ssh: `read --host main2 passes argv and prints remote stdout` (D4); `--host unknown => exit 1 lists host names` (C12); `read <id> not on local, no --host => stderr "id not on local; try --host main2"` only when `hosts:` configured and local lookup misses (C10); no `hosts:` => today's not-found text unchanged; injection-safe id arg `x'; touch ...` (C1). [U1]
- [ ] **Step 2:** Run `bun test test/hosts-read.test.ts` -> FAIL.
- [ ] **Step 3: EXTEND the two handlers:** if `--host` present and not `local`, call `runRemote` and exit with its code; else existing flow. On local not-found with hosts configured, append the hint line naming configured host names. [G6] [U1]
- [ ] **Step 4:** Rerun + `bun test test/cli-read.test.ts test/cli-detail.test.ts` -> PASS.
- [ ] **Step 5: Commit** `feat(cli): read/detail --host passthrough`.

### Task 5: Docs + config example
**Files:**
- Modify: `README.md` (multi-machine section), `oas.config.yaml` (commented `hosts:` example; live entries are added in T7 on the box configs)
- Test: `test/hosts-docs.test.ts`

**Interfaces:** none.

- [ ] **Step 1: Write failing test** `README documents hosts, --host, --local-only, OAS_NO_HOSTS` (D10): asserts those 4 tokens + the `oas:` absolute-path note appear under a `## Multi-machine` heading. [U1]
- [ ] **Step 2:** Run `bun test test/hosts-docs.test.ts` -> FAIL.
- [ ] **Step 3: Write README section** (config block from design, flags, offline behaviour) in plain user words; add commented example to `oas.config.yaml`. [U1]
- [ ] **Step 4:** Rerun -> PASS.
- [ ] **Step 5: Commit** `docs: multi-machine usage`.

### Task 6: Per-host deploy script
**Files:**
- Create: `ops/deploy/oas-host.sh`
- Test: `test/hosts-deploy-script.test.ts`

**Interfaces:**
- Produces: `ops/deploy/oas-host.sh <ssh-host> [expected-sha]`: runs `scripts/install.sh` remotely with `OAS_INSTALL_DIR=~/.oas OAS_BIN_DIR=~/.oas/bin`, then prints the absolute oas path and runs `<abs>/oas --version`; exits non-zero when the sha differs from `expected-sha` (default: `git rev-parse --short HEAD` of local `origin/main`).

- [ ] **Step 1: Write failing test** with fake ssh: `script runs install with OAS_INSTALL_DIR/OAS_BIN_DIR, prints abs path, fails on sha mismatch` (C8, C15, G9). [U1-goal]
- [ ] **Step 2:** Run `bun test test/hosts-deploy-script.test.ts` -> FAIL.
- [ ] **Step 3: Write the script** (`set -euo pipefail`, single-quoted remote command, never touches `~/.local/bin/oas` or an existing checkout [E7]). [G9] [U1-goal]
- [ ] **Step 4:** Rerun -> PASS; `bash -n ops/deploy/oas-host.sh` clean.
- [ ] **Step 5: Commit** `feat(ops): oas-host deploy script`.

### Task 7: Verify, merge, deploy, live proof, Slack post
**Files:** none new; edits only box-local configs (`main4: ~/Documents/Projects/bhd/open-agent-sessions/oas.config.yaml` via repo `oas.config.yaml` live entry; `main2: ~/.config/oas/config.yaml`).

**Interfaces:** consumes everything above.

- [ ] **Step 1:** In the worktree run `bun test` (heavy: via `pueue add -g oas:test -- bun test`) -> exit 0 (D1).
- [ ] **Step 2:** Verifier pass on the branch (record session ID in this plan); merge to `main`; `git push origin main` (install.sh clones GitHub). [U1-goal]
- [ ] **Step 3:** `ops/deploy/oas-host.sh bhd-main2 <merged sha>` -> prints main2 abs oas path, version equals sha (D7).
- [ ] **Step 4:** Add live `hosts:` entries (main4 -> main2 with `oas: ~/.oas/bin/oas` expanded absolute; main2 -> main4 with `oas: /data/c4t/dev/bhd/open-agent-sessions/bin/oas`).
- [ ] **Step 5:** Live proof on main4: run D2, D3, D4, D5, D6 commands; on main2 run D8; save outputs to `flow/proof/2026-12-07-multi-machine.md` and commit.
- [ ] **Step 6:** Post progress to Slack thread 1796628150.324099 (skill `slack-msg`) with D2/D4/D5 results and the merged SHA (D9). [U1-goal]

## Assumptions
- [A1] New code scans faster than main2's old install (90 s [E9]) · not checked: measure in T7 step 5; timeout + cache cover the slow case.
- [A2] GitHub reachable from main2 for `install.sh` · not checked: first action of T7 step 3.
- [A3] `session search` JSON rows share the `SessionSummary` shape (`formatSessionsJson` used at `src/cli/search.ts:246`) · verified by reading call sites only.

## UI plan: none — CLI text/JSON output only; no page, view, dialog or component is added or changed. The only user-visible strings are stderr warnings and the `host:` tag and `(stale)` suffix defined in Global Constraints and T2/T3; they state facts about the user's machines and carry no build, storage or wiring explanation. [U1]

## spb-gotcha-and-strip-loop
| round | plan SHA | gotcha findings (open/closed) | tech-lead findings (open/closed) | strip [OEn] removed | (a) | (b) | @V session id + verdict |
|---|---|---|---|---|---|---|---|
| 1 | f9b7928 | 2 open / 0 | 1 open / 0 | 0 | FAIL | PASS | spb-loop-r1-oas-multi-machine: CONTINUE |
| 2 | 06e79b9 | 3 open / 0 (GC-1, GC-2, TL-1 unapplied; GC-2 strings are dev-explanation copy) | 1 open / 0 | 0 | FAIL | PASS | verifier-r2-oas-multi-machine: CONTINUE |
| 3 | 72a09f6 | 3 open / 0 (GC-1, GC-2, TL-1 still unapplied, verified vs files: test/run-cli.ts absent, 2 different G5 strings in plan T2 vs design:80, no --limit forward rule; GC-2 string `(is oas up to date on main2?)` = dev-explanation cause guess) | 1 open / 0 | 0 | FAIL | PASS | verifier-r3-oas-multi-machine: CONTINUE |
| 4 | e442479 | 2 open / 1 withdrawn (GC-2 dev-explanation copy `(is oas up to date on main2?)` in T2 + 2 conflicting G5 strings vs design:80; TL-1 no --limit forward rule; GC-1 WITHDRAWN: `test/helpers/run-cli.ts` exists, `test/run-cli.ts` does not, plan path is correct) | 1 open / 0 | 0 | FAIL | PASS | verifier-r4-oas-multi-machine: CONTINUE (DoD/stories/cases/UI plan present; GC-2 and TL-1 open 4 rounds, escalate to @metis; writer must apply them) |
| 5 | 781b58a | 2 open / 0 (GC-2 still in T2 line 128: dev-explanation copy `(is oas up to date on main2?)` + conflicts with design:80; TL-1 still no --limit forward rule) | 1 open / 0 | 0 | FAIL | PASS | verifier-r5-oas-multi-machine: CONTINUE (DoD/User stories/Cases/UI plan present; plan unchanged since r4, writer must apply GC-2 + TL-1; open 5 rounds, @metis escalation required) |
| 6 | a8ad2d5 | 2 open / 0 (GC-2 dev-explanation copy `(is oas up to date on main2?)` at T2 Step 1 + conflict with design:80; TL-1 no --limit forward rule; plan body unchanged since r4, diff 781b58a..a8ad2d5 = ledger row only) | 1 open / 0 | 0 | FAIL | PASS | verifier-r6-oas-multi-machine: CONTINUE (DoD/User stories/Cases/UI plan present; GC-2 + TL-1 open 6 rounds; writer must apply, @metis escalation required) |
| 7 | b76985a | 0 open / 2 closed (GC-2 one G5 string `remote oas returned non-JSON output` in design:80, T2, C4; GC-1 withdrawn r4, path `test/helpers/run-cli.ts` verified on disk) | 0 open / 1 closed (TL-1 `--limit` forwarded + re-applied, Global Constraints + T2 test) | 0 | PASS | PASS | verifier-r7-oas-multi-machine: EXIT (DoD/User stories/Cases/UI plan present, UI plan none with reason, 0 dev-explanation strings in copy) |

Open findings for round 2 (step 1):
- [GC-1] T3 Step 1 uses `test/helpers/run-cli.ts`; real file is `test/run-cli.ts` (`test/helpers/` does not exist, only `fake-ssh.ts` is new there). Fix path in T3 + File Structure.
- [GC-2] G5 error text differs: design says `remote oas invalid output (version skew?)`, plan T2 says `unreadable reply from oas (is oas up to date on main2?)`. Pick ONE user-facing string, state facts only (no cause guess), same in design, T2 test and Cases C4.
- [TL-1] T2/T3 do not say whether remote calls get the user's `--limit`. State it: forward `--limit` unchanged to each remote (top-N per host is a superset of global top-N) and re-apply after merge; add a test row for C11.

Writer r7: GC-1 NOT applied: `test/helpers/run-cli.ts` exists on disk (`test/helpers/` holds `run-cli.ts`, `test-db.ts`); `test/run-cli.ts` does not. Plan path is correct (r4 withdrew GC-1). GC-2 applied: one G5 string `remote oas returned non-JSON output` in design, T2 test, C4. TL-1 applied: Global Constraints rule + T2 test row + T3 test row assert `--limit` forwarded and re-applied (C11).

## SCAFFOLD CONTRACT (lock; the ONLY shared brief for RED and GREEN)
Scaffold commit on `feat/multi-machine`; RED branches from the lock SHA, GREEN branches from the lock SHA. Contract gap => STOP, report to lead, never guess. Stub body = `throw new Error('NOT_IMPLEMENTED: oas-multi-machine <name>')`. DB/prisma/migration/FE/API-route: N/A (CLI-only plan, UI plan none). Typecheck: worktree `node_modules` is a symlink to the main4 install (npm ci fails on lockfile); `bun run typecheck` exit 0. No lint script exists in package.json.

Baseline: `bun test` full suite on main has pre-existing failures (cli-gap9-show-alias, cli-gap11-project-scope, cli-session-list-routing, cli-gaps-edge-cases-4: 10 fails, identical on main and on the scaffold). Not caused by this plan; GREEN must not add failures beyond those.

Deviations from the plan text (intentional):
- `runMultiHost` lives in `src/cli/multi-host.ts` (importable by unit tests), NOT inside `bin/oas`; `bin/oas` only calls it.
- `validateHosts` is a separate exported function in `src/config/hosts.ts` that `validateConfig` calls (T1).
- Fake ssh fixture is `makeFakeSsh(dir)` inside EXISTING `test/helpers/run-cli.ts` (not new `fake-ssh.ts`); `runCLI(args, timeoutMs, { env })` gained an optional env param. Plan File Structure line for `fake-ssh.ts` is superseded.

### Items (file::symbol)

#### T1 config + data model [U1] (RED extends: NEW `test/hosts-config.test.ts`; regression `test/config.test.ts`)
- `src/config/types.ts::HostEntry {name, ssh, oas, enabled, timeout_s}` DONE (final). `Config.hosts?: HostEntry[]`, `Config.host_name?: string` DONE.
- `src/core/types.ts::SessionSummary.host?: string`, `.stale?: boolean` DONE (final).
- `src/config/hosts.ts::validateHosts(raw: unknown, hostName?: string): HostEntry[] | undefined` STUB. Behaviour (C9): undefined/empty list => undefined; defaults enabled true, timeout_s 120 (`DEFAULT_HOST_TIMEOUT_S`); throws error text containing `hosts[i]` for non-mapping, empty/missing name|ssh|oas, name `local` (`LOCAL_HOST_NAME`), name equal to `hostName`, duplicate name (name the duplicate), non-boolean enabled, non-positive timeout_s. `oas` required (G2).
- WIRE (GREEN): `src/config/validate.ts::validateConfig` — read `raw.host_name` (non-empty string else error) and `raw.hosts`; return `{ agents: sorted, hosts?, host_name? }` at validate.ts:60; the early returns at :16 and :27 stay `{ agents: [] }` but the `agents === undefined` branch (:27) must still parse `hosts` (config with only `hosts:`). Absent hosts => key absent from result (`Config.hosts` undefined).
- Tests (plan T1 step 1 list): parses defaults; duplicate; `local`; equals host_name; empty ssh; empty oas; absent => undefined.

#### T2 host pull core [U1] [G1-G10] (RED: NEW `test/hosts-core.test.ts` using `makeFakeSsh` from `test/helpers/run-cli.ts`)
All in `src/core/hosts.ts`, all STUB except constants and `hostMsg`:
- Constants (final): `SSH_BASE_ARGS = ["-o","BatchMode=yes","-o","ConnectTimeout=5"]`, `LOCAL_ONLY_FLAG`, `NO_HOSTS_ENV="OAS_NO_HOSTS"`, `CACHE_FILE_MODE=0o600`, `CACHE_DIR_MODE=0o700`.
- `hostMsg` (final strings, pin them in tests): `nonJson(n)` = `n: remote oas returned non-JSON output` [G5/C4]; `unreachable(n)` = `n: unreachable`; `timedOut(n,s)`; `warning(err)` = `host ` + err (stderr line for C4 is `host main2: remote oas returned non-JSON output`); `staleCache(n,ts)` = `host n: unreachable, showing cache from ts` [G8/D6]; `unknownHost(n, names)` = `unknown host "n"; configured hosts: a, b` [C12]; `idNotOnLocal(names)` = `id not on local; try --host a|b` [C10].
- `shellQuote(arg): string` — POSIX `'…'` with `'` => `'\''`. Test (C1): `sh -c "echo " + shellQuote("'; touch /tmp/oas-x-<rand> #")` creates no file.
- `buildRemoteCommand(host, sub, args): string[]` => `["ssh", ...SSH_BASE_ARGS, host.ssh, "<q(host.oas)> <q(sub..)> --local-only <q(args..)>"]` (C2, C8, G1, G2). Single remote command string (argv index 6).
- `runRemote(host, sub, args, opts?): Promise<RemoteRun>` — `Bun.spawn`, `stdin:"ignore"`, `opts.sshBin ?? "ssh"`, kill after `host.timeout_s` (exitCode non-zero + stderr `hostMsg.timedOut`), never throws.
- `defaultCacheDir()` => `$XDG_CACHE_HOME/oas/hosts` else `~/.cache/oas/hosts`; `readCache(name, dir?)` => `{rows, ts}|null`; `writeCache(name, rows, dir?)` file 0600 dir 0700, metadata rows only (C14, G10).
- `pullHost(host, sub, args, opts?): Promise<HostResult>` — runRemote, parse stdout JSON array only (stderr surfaced only on failure); rows tagged `host: host.name`; success => writeCache; non-JSON => `{ok:false,error:hostMsg.nonJson}` (C4); exit!=0 with valid JSON => keep rows + warning (Review Focus 5; the warning must be produced: carry it via `HostResult` — GREEN may add optional field `warning?: string` to the ok:true variant, allowed contract extension, list it in the PR); down/timeout => `{ok:false,error,cache?}` using `readCache` (C3, C5, C6).
- `pullHosts(hosts, sub, args, opts?)` — `Promise.all`-style parallel, order = input order, a slow host never delays others' completion (C3; test: 2 hosts, one `hang` with `timeout_s:1`).
- `mergeRows(local, results, limit?)` — ok rows + local; failed host with cache => cache rows `stale:true` + `hostMsg.staleCache` warning; failed without cache => `hostMsg.warning(error)`; sort `updated_at` desc; `limit` undefined/0 = all; no dedupe (C7, C11, G3, G4); all-down-no-cache => local rows only (Review Focus 2).
- `--limit` forwarded unchanged to each remote (caller passes it inside `args`) AND re-applied by `mergeRows` (C11; test asserts recorded ssh argv contains `--limit` `5`).
- Call sites: none in existing code (new module). Existing test file to extend: none; NEW `test/hosts-core.test.ts` (plan File Structure).

#### T3 CLI list/search fan-out [U1] (RED: NEW `test/hosts-cli.test.ts`, `test/hosts-format.test.ts`; regression: `test/cli-session-list-routing.test.ts`, `test/cli-list.test.ts`, `test/cli-gap10-list-format.test.ts`)
In `src/cli/multi-host.ts` (STUBS): `versionString()`, `multiHostActive(config,{localOnly,env?})`, `selectHosts(config, hostOpt): HostSelection`, `runMultiHost(sub, args, config, opts?): Promise<MultiHostResult>`, `notOnLocalHint(config)`; types `MultiHostResult`, `HostSelection` final.
- WIRE `bin/oas::handleSessionListSubcommand` (bin/oas:917) — after limit validation (:937) and before the `hasTimeFlags` split (:943): parse `--host` (string; note `parseArgs` turns numeric values into numbers and bare `--host` into `true` => error `--host requires a value`), `--local-only` (boolean; `parseArgs` swallows a following non-dash token as its value — pass flag last or normalize), env `OAS_NO_HOSTS`. When `multiHostActive` => `runMultiHost(["session","list"], argsMinusHostFlags, config, ...)`, write stdout/stderr, `process.exit(code)`; else existing path byte-identical (C13). `--host local` and `--local-only` must still run the local path (and `--local-only`/`--host` must be stripped from `parsed.options` before `handleSessionsCommand`/`handleListNewCommand` so unknown-flag handling is unchanged).
- WIRE search: `bin/oas::handleSearchCommand` (bin/oas:504; reached from case `search` :891 and top-level :1083) same gate with sub `["session","search"]`. A3: search JSON rows share `SessionSummary` shape.
- WIRE deprecated shims `list`/`recent`/`sessions` (bin/oas:1030-1047) already forward to `handleSessionListSubcommand`; no extra work.
- WIRE `bin/oas::main` (:977): `--version`/`-v` before the `session` branch => print `versionString()` exit 0. Help text `showHelp` (bin/oas:685-770): add `--host <name|local|all>`, `--local-only`, `OAS_NO_HOSTS=1`.
- WIRE `src/cli/formatters/json.ts::formatSessionsJson` (json.ts:83-92): add `host`, `stale` only when set (no key when undefined => C13 byte-identical). WIRE `src/cli/formatters/text.ts::formatSessionRow` (text.ts:51-66): when `session.host` set prefix `[host] ` (GREEN picks exact tag; pin in test) and suffix ` (stale)` when `stale`, applied BEFORE `truncateText`; no ANSI. Also `formatSessionRowSimple` (text.ts:363) used by search: same tag/suffix.
- Local rows: self-spawn `process.execPath bin/oas <sub> <args> --local-only --format json` so list/search filters are reused; tag `host = config.host_name ?? os.hostname()`; remote rows are SessionSummary-shaped JSON from the other box (note `formatSessionsJson` omits `storage`; `mergeRows` must not require it).
- Tests (plan T3 step 1 list) with `makeFakeSsh` on PATH + temp config via `OAS_CONFIG`-equivalent (see `loadConfig` bin/oas:66 search order: `oas.config.yaml` in cwd first, so tests use a temp cwd) — extend `runCLI(args, timeoutMs, {env})`; `runCLI` always uses `process.cwd()` as cwd, GREEN/RED may add a `cwd` option (additive).

#### T4 read / detail --host [U1] (RED: NEW `test/hosts-read.test.ts`; regression `test/cli-read.test.ts`, `test/cli-detail.test.ts`)
- `runRemoteSession(sub, args, config, hostName)` STUB in `src/cli/multi-host.ts`; passthrough stdout/stderr/exit code (D4), injection-safe id (C1, shellQuote), unknown host => exit 1 + `hostMsg.unknownHost` (C12).
- WIRE `bin/oas::handleReadCommand` (bin/oas:445) before `createReadService` (:474) and `handleDetailCommand` (bin/oas:553) before `createDetailService` (:563): if `parsed.options["host"]` present and !== "local" => `runRemoteSession`, `process.exit(code)`. Strip `--host` from forwarded args (rebuild from `process.argv` slice or the original arg array; `handleSessionCommand` :843 holds `restArgs`, pass them down or reconstruct). Also top-level `read`/`detail` shims at bin/oas:1060-1076.
- Local miss hint (C10): in `src/cli/read.ts:159` and `src/cli/detail.ts:61` (`Session not found: <id>`) the wiring in bin/oas appends `notOnLocalHint(config)` (when non-null) to stderr after the result, exit code stays 1; no hosts configured => unchanged text.

#### T5 docs [U1] (RED: NEW `test/hosts-docs.test.ts`)
- GREEN edits `README.md` (add `## Multi-machine` before `## Architecture`-level sections, README:185 `## Configuration` neighbour) containing tokens `hosts`, `--host`, `--local-only`, `OAS_NO_HOSTS` and the `oas:` absolute-path note; `oas.config.yaml` commented `hosts:` example. No scaffold work.

#### T6 deploy script [U1-goal] (RED: NEW `test/hosts-deploy-script.test.ts` using `makeFakeSsh`)
- `ops/deploy/oas-host.sh <ssh-host> [expected-sha]` STUB (exit 2, stderr `NOT_IMPLEMENTED: oas-multi-machine oas-host.sh`, executable). Behaviour per plan T6 (install via `scripts/install.sh` with `OAS_INSTALL_DIR=~/.oas OAS_BIN_DIR=~/.oas/bin`, print abs path, run `<abs>/oas --version`, non-zero on sha mismatch; default expected-sha `git rev-parse --short origin/main`). T7 (live deploy) is owned by the lead, not by GREEN.

### Existing test files RED must extend (additive only)
- `test/helpers/run-cli.ts` (fixture `makeFakeSsh` + `runCLI` env param already added; RED may add a `cwd` option).
- Regression files named per task above must stay green; new files are the plan's `test/hosts-*.test.ts`.

### Existing call sites that scaffold did NOT wire (GREEN wires; stubs would break nothing today because nothing calls them)
`src/config/validate.ts:16,27,60`; `bin/oas:445,504,553,685,917,977,1030-1083`; `src/cli/formatters/json.ts:83`; `src/cli/formatters/text.ts:51,363`.
