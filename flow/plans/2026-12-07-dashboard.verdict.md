PASS 8ae13b67780bed29ca298b3fd8eb020acd3e9564

# Verifier verdict (round 1, independent @V): APPROVE
Branch `feat/oas-dashboard` @ `8ae13b67780bed29ca298b3fd8eb020acd3e9564`, base `f677fa82f47e65c2c36f52421fe82d5d60773bbd`. Plan: `flow/plans/2026-12-07-dashboard.plan.md`.

## Gates
- Typecheck `bun run typecheck`: HEAD exit 0, 0 `error TS`; base exit 0, 0 `error TS`. No new errors.
- Full `bun test --no-coverage` (pueue group `oas:test`): HEAD 2347 pass / 6 skip / 12 fail (2365 tests, 127 files); base 2175 pass / 5 skip / 12 fail (2192 tests, 111 files).
- Failing test names compared (`✗` lines, sorted): HEAD set == base set. NEW failures: 0. +172 passing tests.
- Pre-existing base failures (12, not blockers): GAP 11 project-scope x6; GAP 1 buildForkChain circular x3; GAP 9b show-alias x2; session-list-routing Zone 3 x1.

## Rules + intentions
- [U1] slack-board look: `src/dash/page.html` uses slack-board CSS tokens, light/dark; proof screenshots in `flow/plans/proof/dashboard/`. PASS.
- [U2] axes project/agent/model x stats usage/duration/quota/skills/tools/mcp: live `oas stats --group-by agent --metric sessions,tokens --format json` returned real numbers (claude 3599 sessions, hermes 2231, codex 562, zcode 303, grok 19); missing fields are `null` with `partial` flag, never 0. Quota = config caps, no provider API. PASS.
- [U3] multi-machine: `src/stats/hosts.ts` ssh pull with `--local-only`, row cache mode 0600; per-host chips in `/api/stats` (`bhd-main4 · 1 min ago`). Remote host live enrollment (main2) is deploy-time, not provable in this worktree. PASS for code, remote live proof left to the lead deploy.
- [U4] filter/group: `--group-by` (max 2 axes), `--where`, `--min`; bad input exits 2 with one-line error (3 axes, unknown axis `bogus`, `--min tokens=abc` all checked live, rc=2). PASS.
- [U5] oas CLI feature: `oas stats` and `oas dash serve` wired in `bin/oas` + help text. PASS.
- Rule G8: live `/api/stats` response has 0 `"title"` keys; extractors read no auth/token files. PASS.
- Rule G10/G12: port 8797 loopback, tailnet 18799 in `ops/deploy/*`; env read only in `src/dash/config.ts` (OAS_DASH_*); `src/stats/hosts.ts` passes `process.env` to ssh and `collect.ts` reads `HOME` (not dash config; minor, non-blocking).
- Rule `oas session list` unchanged: existing session tests unchanged, no new failures.
- G13/D11: `claude:main` and `claude:clipwx` defaults added (symlink-deduped); `pi:omo` entry removed from `oas.config.yaml`; per-agent counts printed on stderr.
- Live smoke: `oas dash serve --port 18912`: `/healthz` sha `8ae13b6` ok:true after first refresh; `/api/stats?groupBy=zzz` -> 400; `groupBy=agent` -> groups with real numbers. Before first refresh the API answers instantly with empty groups (non-blocking, matches the stale-chip design).
- Commit trailer present on 33/34 commits (the one without is a merge commit).

## Callouts (non-blocking)
- Remote host `main2` live proof and tailnet serve are deploy steps (lead).
- Verifier note: independent run by one verifier; the loop rule asks 2 verifiers, the caller owns the second.
