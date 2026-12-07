# Design: OAS multi-machine (atuin-like)

Status: APPROVED 2026-12-07 (self-resolved per user goal)
Intention: `flow/intentions/2026-12-07-multi-machine.md` ([U1])
Method: superpower-brainstorming, questions self-resolved with gotcha-coverage + cite-strip-cost-audit.
Goal words: "implement them completely and also deployed and post progress into that slack channel"
Depended on by: `2026-12-07-dashboard.design.md` (C needs D).

## Requirement
- [U1] "make oas to have the multiple machine feat (like atuin)"
- Atuin outcome = see history of ALL machines from ANY machine, filter by host. Mapped to: `oas session list|read|detail|search` show sessions of every configured machine, tagged `host`, filter `--host`.

## Root facts (evidence)
- [E1] Adapters read LOCAL paths from `oas.config.yaml` (`src/config/types.ts:30` `Config{agents}`); sessions have no host (`src/core/types.ts:6` `SessionSummary`).
- [E2] Session key `(agent, alias, id)` is unique per machine only (AGENTS.md, Adapter section).
- [E3] No sync/server code in repo (`ls src`: adapters cli config core sdk search similarity skill-usage tui types).
- [E4] Stores are GBs: main4 `~/.claude/projects` 9.0G, main2 9.4G + `~/.codex` 8.0G, hermes `state.db` 730M.
- [E5] `oas session list --format json` already prints JSON (`id,title,agent,alias,message_count,created_at,updated_at`). `oas` is a CLI over ssh-able stdout.
- [E6] Install today = symlink `~/.local/bin/oas -> ~/Documents/Projects/bhd/open-agent-sessions/bin/oas` (main4: that path is a symlink to `/data/c4t/dev/bhd/open-agent-sessions`; main2: a REAL checkout). Fresh-install path = `scripts/install.sh` (clones GitHub `main` into `~/.oas`, `bun install`, links `$OAS_BIN_DIR/oas`). Repo is public (HTTP 200).
- [E7] main2 checkout has DIVERGED history (HEAD `4305de3` not in main4 repo; 379 commits; merge-base `eeb311a`; dirty). A `git pull` there is unsafe.
- [E8] Non-interactive `ssh bhd-main2 oas` fails: `oas: command not found` (PATH lacks `~/.local/bin`). Absolute path needed.
- [E9] main2 installed oas: `session list 1 --format json` took 90 s (9 GB claude store, old code). Remote scan time dominates pull latency.
- [E10] ssh main4<->main2 works with BatchMode; tailnet: main2 active, bhd-main3 / yoga / mac1 offline or absent; `bun` at `/usr/local/bin/bun` on main2; main2 has `~/.config/oas/config.yaml`, main4 uses repo `oas.config.yaml`.
- [E11] atuin not installed; mesh = Tailscale + Consul.

## Self-resolved question
Q (earlier brainstorm): find-and-read sessions from another box vs full backup of every session?
A: **Find-and-read.** Reason: [U1] asks for the atuin outcome (see all, filter by host), not backup. Backup copies GBs [E4] and secrets in transcripts, and adds a store nobody asked for. Atuin ships command lines because they are small; session indexes are small, session bodies are not, so bodies stay on their box and are read on demand.

## Approaches (cost in engineering days, incl. upkeep)
| # | Approach | Effort | Offline box | Secrets / size | Deploy per machine | Verdict |
|---|---|---|---|---|---|---|
| A | Pull over ssh (tailnet) at query time + last-good list cache | 1.5-2 d | skipped, shows cached rows marked stale | nothing stored remotely, bodies only on `read`, uses existing ssh keys | install oas once per box, add `hosts:` | **CHOSEN** |
| B | Push metadata index to a central store (atuin-style server/DB) | 5-7 d | works (central) | central copy of all titles; needs DB, auth, writer daemon on every box | daemon + creds on every box | rejected: new service, new secret surface, not asked |
| C | oas server (HTTP API per box) | 6-9 d | skipped | new listener, new auth | service per box | rejected: ssh already gives authn + encryption |
| D | Full backup/sync of sessions | 8-12 d | works | GBs, secrets duplicated | rsync jobs | rejected: [E4], not asked |

## Verdict
A. Fewest moving parts: reuses ssh keys, tailnet, and the existing `oas ... --format json` output [E5]. No server, no new secret, no GB copy.

## cite-strip: PRIMARY table
| Your exact words | Files and lines | Required work |
|---|---|---|
| "make oas to have the multiple machine feat" | `src/config/types.ts:30` (`Config`), `src/config/validate.ts:14` (`validateConfig`) | Add `hosts?: {name, ssh, oas?, enabled?}[]` and `host_name?` (default `os.hostname()`); validate unique names, no `local`/own name. |
| "multiple machine feat" (data model) | `src/core/types.ts:6` (`SessionSummary`) | Add optional `host?: string`; local rows get local host name. |
| "multiple machine feat" (pull) | new `src/core/hosts.ts`; `bin/oas` `handleSessionListSubcommand` (~line 840-860 + parse at 350 `parseArgs`) | `pullHostSessions(host, args)`: `ssh -o BatchMode=yes -o ConnectTimeout=5 <ssh> <oas> session list --format json --local-only ...` parallel, per-host timeout, stdout JSON only; merge + sort by `updated_at`. |
| "like atuin" (see all machines from any machine) | `bin/oas` list/read/detail/search handlers; `src/cli/formatters/text.ts`, `json.ts:83` (`formatSessionsJson`) | Default list = local + all enabled hosts; `host` column / JSON field; `--host NAME|local|all`, `--local-only`. `read/detail <id> --host NAME` -> same ssh passthrough (body read on demand). |
| "like atuin" (offline machine) | new `src/core/hosts.ts`; cache `~/.cache/oas/hosts/<name>.json` | Write cache after each successful list pull; on failure/timeout print `host main2: unreachable, showing cache from <ts>` (stderr) and mark rows `stale:true`; no cache -> warning only. |
| deploy to each machine | new `ops/deploy/oas-host.sh` | `ssh <host>` run `scripts/install.sh` with `OAS_INSTALL_DIR=~/.oas OAS_BIN_DIR=~/.oas/bin` (leaves diverged checkout and `~/.local/bin/oas` untouched, [E7]); verify `~/.oas/bin/oas --version`. |

## cite-strip: secondary cost comparison
| quote | init solutions | strip solutions | why strip still meets quote |
|---|---|---|---|
| "multiple machine feat (like atuin)" | B central index + sync daemon (5-7 d) | A pull over ssh + cache (1.5-2 d) | all machines visible from any box, filter by host; bodies stay put. Saves ~4-5 d + upkeep of a service and DB. |
Cost buckets (work-days): authoring 0.3 · decision round 0 (self-resolved) · execution 1.5-2 · upkeep 0.1 (ssh path config) · policy tax 0 · rework risk 0.3 (remote latency [E9]) · total ~2.2-2.7; init ~6-8.
Verdict: strip-cost-now. No unmapped obligation remains (no server, no sync daemon, no backup, no auth layer, no host registry service).

## Design
- Config (each box lists the OTHERS; local box implicit):
  ```yaml
  host_name: main4            # optional, default os.hostname()
  hosts:
    - name: main2
      ssh: bhd-main2          # tailnet name, key auth, BatchMode
      oas: ~/.oas/bin/oas     # absolute path, non-interactive PATH is bare [E8]
  ```
- `--local-only` (and env `OAS_NO_HOSTS=1`): ignore `hosts:`. Remote calls ALWAYS pass it (no fan-out loop).
- ssh safety: args passed through a single-quote escaper (ssh joins argv into a shell string); `stdin` closed; stdout parsed as JSON, stderr kept separate (adapters print warnings to stderr).
- Ordering/merge: concat then sort `updated_at` desc, apply `--limit` after the merge; each host also gets the same filters (`--agent --alias --q --last --since --until`) so remote scans less.
- Identity: `host` + `agent:alias:id`. `read <id>` without `--host` stays local; an id found only remotely -> error `id not on local; try --host main2` (listing hosts where `list --q <id>` hit is NOT built).
- `stats` for the dashboard (separate design) reuses `pullHost()` with another subcommand; same cache module.

## Gotcha coverage (self-resolved)
| # | Trigger -> wrong result | Safeguard | Assertion (fails today) |
|---|---|---|---|
| G1 | remote also has `hosts:` -> recursive fan-out A->B->A | `--local-only` on every remote call | test: fake ssh records argv, contains `--local-only` |
| G2 | non-interactive ssh PATH lacks oas [E8] | `oas:` absolute path per host; validate non-empty | test: default `oas` not used when `oas:` set; install script prints abs path |
| G3 | session id collides across hosts [E2] | rows keyed `(host,agent,alias,id)`; no cross-host dedupe | test: same id on 2 hosts -> 2 rows, host differs |
| G4 | host unreachable/slow ([E9] 90 s) | per-host timeout (default 120 s, `timeout_s:` per host), parallel pulls, others returned first, cache fallback | test: stub hanging ssh -> result returns after timeout with local rows + stale cache |
| G5 | adapter warning text on remote stdout breaks JSON.parse | parse stdout only; invalid JSON -> host error `remote oas returned non-JSON output` (stderr: `host <name>: remote oas returned non-JSON output`), never silent drop | test: non-JSON stdout -> warning, exit 0, local rows intact |
| G6 | title/arg with `;`, quotes, `$()` injects into remote shell | quote escaper | test: `--q "a'; touch /tmp/x #"` -> argv single-quoted, file not created |
| G7 | silent drop of a host (BC7) | every skipped host named on stderr; JSON stdout stays a plain array | test: failing host -> stderr line names host |
| G8 | stale cache shown as live | `stale:true` + ts on rows, text mode suffix `(stale)` | test |
| G9 | remote oas older than needed (diverged main2 checkout [E7]) | deploy installs separate `~/.oas`; version printed by `oas --version` checked in deploy script | deploy proof |
| G10 | secrets | no credentials stored by oas; transcripts only fetched by `read`; cache holds metadata (titles) in `~/.cache/oas/hosts` mode 0600 | test: cache file mode 0600 |

## Files expected
- new: `src/core/hosts.ts` (+ `.test.ts`), `ops/deploy/oas-host.sh`
- edit: `src/config/types.ts`, `src/config/validate.ts`, `src/core/types.ts`, `bin/oas` (list/read/detail/search + help text), `src/cli/formatters/text.ts`, `src/cli/formatters/json.ts`, `docs/` usage text (`README.md` multi-machine section), `oas.config.yaml` example (hosts: main2)
- tests: `test/hosts-*.test.ts` using a fake `ssh` executable on PATH (RED tests committed first per AGENTS.md TDD).

## UI plan: none -- CLI only (text column + JSON field).

## Deploy + live proof steps
1. Merge to `main`, `git push origin main` (install.sh clones GitHub).
2. main4: repo is live checkout (symlink [E6]); nothing to deploy.
3. main2: `ops/deploy/oas-host.sh bhd-main2` -> `~/.oas/bin/oas --version` equals main SHA.
4. main2 `~/.config/oas/config.yaml`: add `hosts: [main4 ... oas: /data/c4t/dev/bhd/open-agent-sessions/bin/oas]` (adds main4); main4 `oas.config.yaml`: add main2 entry.
5. Proof (binary, user-observable): on main4 `oas session list --format json --limit 0` contains rows with `host":"main2"` AND `"main4"`; `--host main2` filters; `oas session read <main2 id> --host main2` prints a transcript; block ssh (wrong host name in a temp config) -> stderr names host, exit 0, local rows present.
6. Post progress to Slack thread (1796628150.324099) after verifier PASS + merge + deploy.

## Adjacent paths (checked)
- TUI (`src/tui`) lists sessions via the same list service: shows local only; NOT in scope [U1 = CLI feature]; named so it is not a surprise.
- SDK (`src/sdk`) unchanged: `host` is an additive optional field.
- bhd-yoga / bhd-mac1 offline: not enrolled; adding = one `hosts:` entry + `oas-host.sh`.
- Pre-existing callouts, not fixed here: main4 config lacks claude (`~/.claude-clipwx`, `~/.claude`) and `pi:omo` path missing (belongs to dashboard item R1/R2 data coverage).

## Assumptions
- [A1] New code scans faster than main2's installed code ([E9]) · not checked: measure after `oas-host.sh`; timeout + cache cover the slow case.
- [A2] GitHub reachable from main2 for `install.sh` · not checked: first step of deploy.
