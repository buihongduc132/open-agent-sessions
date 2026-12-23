# Fix oas #80: Pi parentId vs parentSessionId, bounded detail/snippet read, and searchSessions
> Plan ID: `oas-80-pi-parent-and-bounded-read` · Method: `10-plan-declarative` · Tier: Standard (trigger: adapter + CLI fix across pi-digest, pi, bin/oas)
> Created: 2026-12-24 · Last reconciled: 2026-12-24
> Working Status: wip
> Deployment: local-main2 (~/.oas/open-agent-sessions): todo
> Branch: fix/oas-80-pi-parent · Worktree: /home/bhd/Documents/Projects/bhd/open-agent-sessions-wt/fix-oas-80-pi-parent
> Location: flow/plans/2026-12-24_oas-80-pi-parent-and-bounded-read.md · Items: 4 total (0 implemented, 4 pending)

## Requirement (verbatim)
- `[U1]` (cite `GitHub issue buihongduc132/open-agent-sessions#80`): "`src/adapters/pi-digest.ts` (before #71: `parsePiSession`) takes the first `parentId` of any event as `parentSessionId`. In the pi format `parentId` links a message to the previous message, so nearly every session looks like a sub-session and is hidden from the default list."
- `[U2]` (cite `GitHub issue buihongduc132/open-agent-sessions#80`): "Pi detail / snippet load (`getSessionDetail` -> `parsePiMessages`) still reads every file of a session dir in full (largest file on main2: 497 MB). Bound that read BEFORE this fix un-hides the sessions, or the memory problem of #71 returns through `--with-snippet`."
- `[U3]` (cite `GitHub issue buihongduc132/open-agent-sessions#80`): "`contentContains(dirPath)` in pi `searchSessions` is given a directory, so content search never matches."

## _invalidate — AS-IS origin and minimum 100%-FIT
| [U#] individual verbatim line + resolvable source | target accepted result | existing baseline (verified or NOT_VERIFIED) | smallest necessary delta | omission failure | simpler full-fit option and incremental cost | selected FIT verdict |
|---|---|---|---|---|---|---|
| `[U1]` (`oas#80`) | Real pi sessions with message `parentId` appear in default `oas list` (`parentSessionId: undefined`), while `session.parentSession` (if present) still sets `parentSessionId` | Verified: `pi-digest.ts:81-82` sets `parentSessionId = record.parentId`, `PARSER_VERSION = "pi-list-1"` | Read `parentSession` only on `record.type === "session"`; bump `PARSER_VERSION` to `"pi-list-2"`; update `test/pi-adapter-phase2.test.ts:151-185` | 289/290 pi sessions on `bhd-main2` remain hidden as false sub-sessions | Single conditional in `digestPiFile` + version bump | FIT |
| `[U2]` (`oas#80`) | `getSessionDetail` / `parsePiMessages` never reads a 497 MB file into a whole-file string and bounds accumulated message memory | Verified: `pi.ts:478` calls `splitJsonlLines(readFileSync(filePath, "utf8"))`; `bin/oas:676` calls `getDetail` with `{}` | Stream via `forEachJsonlLine`, apply `mode`/`selection`/`role`/`userOnly` during streaming, enforce `MAX_DETAIL_BYTES` (16 MiB) cap, and pass `{ mode: "all_no_tools" }` from `--with-snippet` | Un-hiding 290 pi sessions triggers `oas sync --with-snippet` OOM on 497 MB files | Reuse existing `forEachJsonlLine` from `fs-utils.ts` | FIT |
| `[U3]` (`oas#80`) | `searchSessions` matches text inside pi `.jsonl` files | Verified: `pi.ts:167` calls `contentContains(dirPath, needle)` on a directory | Iterate `collectJsonlFiles(dirPath)` and stream via `forEachJsonlLine` with early return | `oas search` never matches pi session content | Reuse `collectJsonlFiles` + `forEachJsonlLine` | FIT |

## Examples (before design)
- E1 `[U1]` normal: Given a pi JSONL session with `{"type":"session","id":"s1"}` and `{"type":"message","id":"m1","parentId":"e0",...}`, When `listSessions()` runs, Then `parentSessionId` is `undefined` and `oas sessions --agent pi` lists the session.
- E2 `[U1]` sub-session: Given a pi JSONL session whose `type: "session"` header has `parentSession: "parent-s0"`, When `listSessions()` runs, Then `parentSessionId` is `"parent-s0"`.
- E3 `[U2]` costly edge: Given a large pi JSONL file (or `--with-snippet`), When `getSessionDetail` / `parsePiMessages` runs, Then it streams via `forEachJsonlLine` (never `readFileSync`), `--with-snippet` passes `{ mode: "all_no_tools" }`, `last_message`/`first`/`last` bound retained messages, and unbounded reads cap at `MAX_DETAIL_BYTES` (16 MiB).
- E4 `[U3]` normal: Given a pi session dir with a `.jsonl` file containing `"needle-xyz"`, When `searchSessions({ text: "needle-xyz" })` runs, Then it streams the `.jsonl` files in `dirPath` and returns the matching session.

## DOD
Done = RED tests committed by Agent A -> GREEN implementation by separate Agent B -> full `bun test` + `tsc --noEmit` pass -> `@V` APPROVE -> merged to `origin/main` -> deployed to `~/.oas/open-agent-sessions` on `bhd-main2` -> live `oas list --agent pi --with-snippet` + `oas sync` proof posted.

## Current system
Baseline: `buihongduc132/open-agent-sessions` · worktree `/home/bhd/Documents/Projects/bhd/open-agent-sessions-wt/fix-oas-80-pi-parent` · base SHA `78f5b5a` (`origin/main`) · deployed on `bhd-main2` at `/home/bhd/.oas/open-agent-sessions` (`78f5b5a`).
- `src/adapters/pi-digest.ts:14,81-82`: `PARSER_VERSION = "pi-list-1"`; `if (!digest.parentSessionId && typeof record.parentId === "string")` sets `parentSessionId` from any event's `parentId`.
- `src/adapters/pi.ts:167`: `contentContains(dirPath, needle)` passes a directory to `readFileSync`.
- `src/adapters/pi.ts:478`: `parsePiMessages` calls `splitJsonlLines(readFileSync(filePath, "utf8"))`.
- `src/adapters/pi.ts:566`: `sessionUsesTool` calls `splitJsonlLines(readFileSync(filePath, "utf8"))`.
- `bin/oas:245-258,672-678`: `createDetailService` calls `adapter.getSessionDetail(query.id, {})`; `--with-snippet` passes `{}`.

## Approach
Scope mode: hold (fix #80 only).
- Minimal/Chosen: Fix `parentSessionId` extraction in `pi-digest.ts` + bump `PARSER_VERSION`, stream `parsePiMessages` / `searchSessions` / `sessionUsesTool` via `forEachJsonlLine` with streaming selection + `MAX_DETAIL_BYTES` (16 MiB) cap, and pass `{ mode: "all_no_tools" }` from `--with-snippet`.
- Rejected: Rewriting `buildSnippet` / `attachSnippets` interface across all 9 adapters (unnecessary blast radius).

## Non-goals / Later
- Changing non-pi adapters (`claude`, `codex`, `opencode`, etc.).

## Unknowns
None.

## Items
- [ ] `I1` `[U1]`: `pi-digest.ts` ignores message `parentId`, reads `parentSession` only on `type === "session"`, and bumps `PARSER_VERSION` to `"pi-list-2"` (cite `[U1]` "takes the first `parentId` of any event as `parentSessionId`"; examples E1, E2) — {W}: coder-green · {G}: verifier · Check: `bun test test/pi-adapter-issue80.test.ts` + `test/pi-adapter-phase2.test.ts` pass.
- [ ] `I2` `[U2]`: `parsePiMessages` streams via `forEachJsonlLine` with streaming `mode`/`selection`/`role`/`userOnly` and `MAX_DETAIL_BYTES = 16 MiB` cap, and `bin/oas` `--with-snippet` passes `{ mode: "all_no_tools" }` (cite `[U2]` "Bound that read BEFORE this fix un-hides the sessions"; example E3) — {W}: coder-green · {G}: verifier · Check: `bun test test/pi-adapter-issue80.test.ts` (large-file + bounded-read test) passes; `rg -n "readFileSync" src/adapters/pi.ts` returns 0 matches.
- [ ] `I3` `[U3]`: `searchSessions` and `sessionUsesTool` stream `.jsonl` files in `dirPath` via `forEachJsonlLine` instead of `contentContains(dirPath, needle)` (cite `[U3]` "`contentContains(dirPath)` in pi `searchSessions` is given a directory"; example E4) — {W}: coder-green · {G}: verifier · Check: `bun test test/pi-adapter-issue80.test.ts` content-search test passes.
- [ ] `I4` `[U1][U2][U3]`: RED tests in `test/pi-adapter-issue80.test.ts` committed before GREEN implementation (examples E1-E4) — {W}: coder-red · {G}: verifier · Check: `bun test test/pi-adapter-issue80.test.ts` fails on `78f5b5a` (RED) and passes after GREEN.

## Coverage (two-way)
| [U#] | Items | Examples | Status |
|---|---|---|---|
| `[U1]` | `I1`, `I4` | E1, E2 | covered |
| `[U2]` | `I2`, `I4` | E3 | covered |
| `[U3]` | `I3`, `I4` | E4 | covered |

## Dependencies
| dependent | blocker | artifact | blocker owner | blocker wave ≤ dependent wave |
|---|---|---|---|---|
| `I1`, `I2`, `I3` | `I4` | Committed RED test `test/pi-adapter-issue80.test.ts` | coder-red | wave 0 ≤ wave 1 |

## Implementation Manifest
| File | State | Operation | Function | Logic | Inputs/Outputs | RED Test | Requirement |
|---|---|---|---|---|---|---|---|
| `src/adapters/pi-digest.ts` | exists | edit | `digestPiFile`, `PARSER_VERSION` | Bump `PARSER_VERSION` to `"pi-list-2"`; read `parentSession` only when `record.type === "session"` | `PiLine` -> `PiDigest` | `pi-adapter-issue80.test.ts` | `[U1]` |
| `src/adapters/pi.ts` | exists | edit | `parsePiMessages`, `searchSessions`, `sessionUsesTool` | Stream via `forEachJsonlLine`, apply selection/mode/bytes cap while streaming | `dirPath`, `opts` -> `SessionMessage[]` / `boolean` | `pi-adapter-issue80.test.ts` | `[U2]`, `[U3]` |
| `bin/oas` | exists | edit | `createDetailService`, `handleListNewCommand` | Allow optional `SessionReadOptions` in `createDetailService`; pass `{ mode: "all_no_tools" }` in `--with-snippet` | `DetailQuery` -> `SessionDetail` | `pi-adapter-issue80.test.ts` | `[U2]` |
| `test/pi-adapter-phase2.test.ts` | exists | edit | `parentSessionId extraction` | Update synthetic test from `message.parentId` to `session.parentSession` | `SessionSummary` | `pi-adapter-phase2.test.ts` | `[U1]` |

## Premortem
- Verifier per unit: RED (`coder-red`), GREEN (`coder-green`), and Gate (`verifier`) are separate agents.
- One-way doors:
  - `PARSER_VERSION` bump: reversible? YES (bump again if needed) | undo cost: 1 line | owner: coder-green.
  - Deploy to `~/.oas/open-agent-sessions`: reversible? YES (`git checkout <prev-sha>` in `~/.oas/open-agent-sessions`) | undo cost: <1 min | owner: deployer.
- Failure modes:
  | Failure (concrete input/state) | Detected by | Rescue | Test |
  |---|---|---|---|
  | Stale `~/.cache/oas/list/pi-*.json` still has `parentSessionId` from `pi-list-1` | `oas list --agent pi` still shows 1 session | `PARSER_VERSION = "pi-list-2"` invalidates old fingerprints automatically | Cache version test |
  | 497 MB pi file with all text (no tools) exhausts RAM in `parsePiMessages` | OOM / >16 MiB heap | `MAX_DETAIL_BYTES = 16 MiB` stops buffering messages once reached | Bounded-read test |
  | `test/pi-adapter-phase2.test.ts` breaks because it asserted `message.parentId` | `bun test` | Update synthetic test to match real pi `session.parentSession` format | `bun test test/pi-adapter-phase2.test.ts` |

## Delivery path
| Stage | {W} | {G} | Command / artifact | Exit evidence |
|---|---|---|---|---|
| 1. Plan | agy | verifier | `flow/plans/2026-12-24_oas-80-pi-parent-and-bounded-read.md` | `@V` APPROVE |
| 2. RED | coder-red | verifier | `test/pi-adapter-issue80.test.ts` | Committed RED, `bun test` fails on base |
| 3. GREEN | coder-green | verifier | `pi-digest.ts`, `pi.ts`, `bin/oas`, `pi-adapter-phase2.test.ts` | Full `bun test` + `tsc --noEmit` pass |
| 4. Merge + Deploy | agy | verifier | Merge to `origin/main`, update `~/.oas/open-agent-sessions` | Live `oas list --agent pi --with-snippet` + `oas sync` pass |

## Readiness
Proposed by {W}: READY
Issued by {G}: APPROVE · verifier `3133a59a-46cf-4d32-8534-355b0c91fdb3` · 2026-12-24

## Workarounds / Monkey Patches
none
