# pi adapter: list without re-reading every session file (issue #71)
> Plan ID: `oas71-pi-list-cache` · Tier: Standard · Method: cmd `10a-troubleshoot-bug-report` -> `10-plan-declarative`
> Created: 2026-12-23 · Working Status: wip · Deployment: main4:todo - main2(prod):todo
> Branch: fix/oas-71-pi-list-cache · Worktree: /data/c4t/dev/worktrees/oas-71-pi-cache · Items: 4

## Requirement (verbatim, Slack #bhd-metal-ops thread 1796761876.649179)
- [U1] "main2 machine being dead 2 times a row today. Identify the exact cause and resolve it ;"
- [U2] "check if the main2 is good now , because that machine is serving prod as well ; do not making it that unstable;"
- [U3] "Run 10a-troubleshoot-bug-report on open-agent-sessions issues #71 and #72" · "DOD: merged to main + deployed + live proof on the target env"

## _invalidate
| U | target result | baseline (measured on bhd-main2, 2026-12-23) | delta | omission failure | simpler option | verdict |
|---|---|---|---|---|---|---|
| U1 U2 | remote list is fast and small | pi listSessions 286.5 s, 4.65 GB peak RSS; codex 21.8 s; claude 3.2 s; snippet phase 7 s; sync 236-292 s of a 300 s limit | per-file digest cache + line streaming in the pi adapter | prod host reads 15 GB over NFS every 10 min | disable pi adapter in main2 config: main2 loses pi sessions | FIT: code fix |

## Current system
- `src/adapters/pi.ts` `listSessions` -> `collectSessionDirs` -> `parsePiSession` -> `readFileSync` + `splitJsonlLines` on EVERY file, every run.
- main2 `~/.pi/agent/sessions` -> NFS from main4: 25,886 files, 15.1 GB, largest 497 MB.
- Issue premise "`--with-snippet` causes it" is WRONG: instrumented run = listing 257.6 s before the first snippet load.
- Row cache exists for stats only: `src/stats/rowcache.ts` `createRowCache`, `src/stats/extract/common.ts` `fileFingerprint`.

## Approach
Reuse `createRowCache` (make generic) + `fileFingerprint` (path, size, mtime). Rejected: config disable (loses data); SNIPPET_BATCH 8->2 (snippet phase is 7 s of 265 s).

## Non-goals / Later
- pi `parentId` (message link) read as parent session hides pi sessions from default list: separate bug, file an issue. The issue records the dependency: pi detail/snippet load still reads a whole session dir, so bound that read BEFORE the parentId fix un-hides sessions.
- codex list 22 s; `session search` cost (#74).

## Items
- [ ] pi-stream: `forEachJsonlLine(path, fn)` in `src/adapters/fs-utils.ts`: sync, chunked, never holds the whole file (cite U2) — {W}: GREEN agent · {G}: verifier · Check: lines equal to `splitJsonlLines` for CRLF, blank lines, multibyte chars across a chunk edge, no final newline, line longer than a chunk.
- [ ] pi-cache: unchanged file is not re-read by the next `listSessions` / `searchSessions` (cite U1) — Check: after first list, `chmod 000` the file -> second list returns the same title and message_count (fails today).
- [ ] pi-progress: a cold run killed midway keeps progress (flush every 200 new digests and at end) (cite U1) — Check: cache file exists after >200 files before the run ends.
- [ ] pi-live: deployed on main4 and main2; main2 cache warmed once (cite U3) — Check: warm list < 60 s, peak RSS < 1 GB; `oas sync` from main4 < 90 s.

## Behaviour contract (unchanged output)
- title = first user text in file order; message_count = sum; created/updated = min/max over files; parentSessionId = first parentId in file order; invalid timestamp still fails the listing and is not cached.
- Cache: `<listCacheDir | XDG_CACHE_HOME/oas | ~/.cache/oas>/list/pi-<alias>/rows.json`, mode 0600; adapter option `listCacheDir`. Corrupt cache = empty. Deleted files drop out.

- Digest cache has its OWN parser version constant (`pi-list-1`) in the fingerprint; a change of digest logic bumps it.
- `retain` (drop deleted files) runs ONLY after a complete `listSessions` walk. Never during a periodic flush, never from `searchSessions`, time-range, detail or tool search.
- Every pi test (old and new) points the cache at a temp dir (`listCacheDir` or `XDG_CACHE_HOME`); no test writes the real HOME.

## Coverage
| U | items |
|---|---|
| U1 | pi-cache, pi-progress |
| U2 | pi-stream, pi-cache |
| U3 | pi-live |

## Manifest
| File | Operation | Function | RED test |
|---|---|---|---|
| src/adapters/fs-utils.ts | add | forEachJsonlLine | test/pi-adapter-list-cache.test.ts (new: no existing file covers caching) |
| src/stats/rowcache.ts | generic type `RowCache<T = AdapterSessionStats>` | createRowCache | existing stats tests stay green |
| src/adapters/pi.ts | digest + cache | parsePiSession, listSessions, searchSessions | same new file; keep test/pi-adapter*.test.ts green |

## User paths
`oas session list --local-only --format json --limit 0 --with-snippet` on main2 · `oas sync` on main4 · `oas session list --host bhd-main2`.
Adjacent: `oas session search`, `oas session detail --agent pi`, `oas stats` (shares rowcache).

## Premortem
| Failure | Detected by | Rescue | Test |
|---|---|---|---|
| file grows, stale digest served | changed size/mtime test | fingerprint miss | append line -> count rises |
| cold run > 300 s remote timeout | sync.log | periodic flush; warm once at deploy | pi-progress |
| cache dir not writable | stderr line | list still returns rows | read-only cache dir test |
| test writes real HOME cache | review | tests pass listCacheDir | all new tests |

## Delivery path
RED (agent A) -> GREEN (agent B) -> `bun test` in pueue -> verifier -> PR + CI -> merge -> pull on main4 + main2 -> warm -> live proof. Rollback: `git revert` + delete `~/.cache/oas/list`.

## Root cause
this is the deepest root cause. Which is the root cause of the slow/large remote list (#71) and of the sync runs near the 300 s limit that fed the 2026-12-08 orphan pile-up: the pi adapter re-reads every session file in full on every list. Evidence: per-adapter timing 286.5 s of ~312 s. Verifier verdict: APPROVE (agent a4652a9a714b3b15b, plan 0f1ad69).
