# oas sync: per-host lock and backoff (issue #72)
> Plan ID: `oas72-sync-lock-backoff` · Tier: Standard · Method: cmd `10a-troubleshoot-bug-report` -> `10-plan-declarative`
> Created: 2026-12-23 · Working Status: wip · Deployment: main4:todo - main2(prod):todo
> Branch: fix/oas-72-sync-lock · Worktree: /data/c4t/dev/worktrees/oas-72-sync-lock · Items: 3

## Requirement (verbatim)
- [U2] "check if the main2 is good now , because that machine is serving prod as well ; do not making it that unstable;" (Slack thread 1796761876.649179)
- [U3] "Fire this bugs into oas as well ;" · sweep: "Run 10a-troubleshoot-bug-report on open-agent-sessions issues #71 and #72" · "DOD: merged to main + deployed + live proof"
- Issue #72 acceptance (filed for U3): "Two concurrent `oas sync` to one host -> second exits fast with a clear message. 3 consecutive timeouts -> host backed off."

## _invalidate
| U | target | baseline | delta | omission failure | simpler option | verdict |
|---|---|---|---|---|---|---|
| U2 U3 | one pull per host at a time, from any caller | cron line has `flock -n -E 0` (cron vs cron is safe); a manual `oas sync` takes no lock; no backoff | lock + failure state inside `syncHost` | plan 2026-12-07 C17 "Cron sync overlaps manual sync -> second run skips" is not true; a timing-out host is retried every 10 min | document flock for manual runs: relies on the caller | FIT: in-process |

## Current system
- `src/core/index-sync.ts` `syncHost` / `syncHosts`; cron from `ops/deploy/oas-sync-schedule.sh`.
- Overlap on 2026-12-08 came from orphaned REMOTE processes, fixed by PR #70; not from cron overlap.

## Approach
New `src/core/sync-guard.ts`, called by `syncHost`. Lock = `BEGIN EXCLUSIVE` (busy_timeout 0) on `<replicaDir>/<host>.lock.db` via `bun:sqlite`: an OS file lock, atomic, freed by the kernel when the process dies, so no PID, no stale lock, no takeover race. Create the replica dir (0700) BEFORE opening the lock. Only `SQLITE_BUSY` means "already running". Sanitise the host name in both file names. Test: start with no replica dir. Failure state = `<replicaDir>/<host>.sync-state.json`. Keep the cron flock. Rejected: PID lockfile (PID reuse = permanent skip; empty-file takeover race).

## Non-goals
- Remote MemoryMax wrapper (issue says optional) · `--fresh` live pulls (user runs them on purpose).

## Items
- [ ] sync-lock: second `syncHost` for a host while one runs returns ok:false at once, no ssh, line `host <n>: sync already running, skipped` (cite U2; issue acceptance) — {W}: GREEN · {G}: verifier · Check: two concurrent syncHost with a slow fake ssh -> one ssh call (fails today); two separate processes -> same; lock holder killed with SIGKILL -> next sync runs. Lock released on success, failure and throw. Lock file cannot be opened -> sync runs unguarded.
- [ ] sync-backoff: after 3 consecutive TIMEOUTS (local timer, or remote exit 124/137; `pullHost` reports `timedOut`) the next call makes no ssh until `min(10 min * 2^(n-3), 60 min)` passes; line `host <n>: backed off after <n> timeouts, next try in <m>m (reset: delete <file>)`. Any other outcome (success, ssh 255, other exit) resets the count; a lock skip changes nothing (cite U2) — Check: fake clock via `opts.now`; 5 ssh-255 failures never back off.
- [ ] sync-live: deployed on main4; two concurrent `oas sync` -> second exits fast with the message (cite U3).

## Coverage
| U | items |
|---|---|
| U2 | sync-lock, sync-backoff |
| U3 | sync-live |

## Manifest
| File | Operation | Function | RED test |
|---|---|---|---|
| src/core/sync-guard.ts | new | acquireSyncLock, backoffRemainingMs, recordSyncResult; `src/core/hosts.ts` pullHost adds `timedOut` | test/index-sync.test.ts (extend) |
| src/core/index-sync.ts | wrap | syncHost | same |

## User paths
`oas sync` (cron), `oas sync` by hand, `oas sync --host bhd-main2`.
Adjacent: `session list` from replica, `session list --fresh`, main2 cron pull of main4.

## Premortem
| Failure | Detected by | Rescue | Test |
|---|---|---|---|
| holder killed -9 or reboot | SIGKILL test | kernel frees the file lock | next sync runs |
| main2 reboot (ssh 255) triggers backoff | ssh-255 test | only timeouts count | no backoff after 5x 255 |
| corrupt state file | test | treated as no failures | corrupt json |
| replica dir read-only | existing D15 test | guard is best effort, existing "replica not written" line | existing test stays green |

## Delivery path
RED (agent A) -> GREEN (agent B) -> `bun test` in pueue -> verifier -> PR + CI -> merge -> pull on main4 + main2 -> live proof. Rollback: `git revert`; with no sync running, delete `*.lock.db` / `*.sync-state.json` in `~/.cache/oas/index`.

## Root cause
this is the deepest root cause. Which is the root cause of the unguarded manual overlap and unlimited retry: the guard lives in the cron line, not in `syncHost`. Verifier verdict: APPROVE (agent a4652a9a714b3b15b, plan e385589).
