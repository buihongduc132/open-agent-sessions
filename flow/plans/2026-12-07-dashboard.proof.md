# oas-dashboard proof (GREEN lane)

## T5 step 5: codex rollout benchmark (A1)
Command: `OAS_STATS_BENCH=1 bun test test/stats-extract-sqlite.test.ts -t bench` against real ~/.codex/state_5.sqlite.
Result: `BENCH codex rolloutTools: 562 threads, 10526 ms / 1000` -> exceeds the 5000 ms / 1000 limit (bench test fails by design).
Decision: `rolloutTools` default stays **false** (src/stats/extract/codex.ts); codex tools/mcp/skills stay null.

## T7 step 5: live `oas stats` (D1, D11)
Command: `bun bin/oas stats --group-by agent --metric sessions,tokens --format text --local-only` (7.9 s wall)
```
agent     sessions  tokens
claude    3572      221113359~
hermes    2231      78460320
codex     562       2668453160
zcode     303       n/a
grok      19        n/a
opencode  12        0
pi        1         0
total     6700      2968026839~
```
stderr: `oas stats: bhd-main4: opencode:default=12 codex:sessions=562 claude:main=3572 hermes:hermes=2231 gemini:gemini=0 antigravity:antigravity=0 pi:pi=1 zcode:zcode=303 grok:grok=19`
Note: ~/.claude-clipwx/projects is a symlink to ~/.claude/projects (same real path), so withDefaultClaude counts it once.
Before the dedupe the run printed claude:main=3571 and claude:clipwx=3571 (7142 sessions, double count).

## T11 step 5: UI proof (D12)
Server: `bun bin/oas dash serve --port 8797`; Chrome headless via CDP; script emulated prefers-color-scheme dark/light at 1280 and 390 px.
Screenshots: flow/plans/proof/dashboard/{first,empty,error}-{dark,light}-{1280,390}.png (12 files).
- document.documentElement.scrollWidth <= innerWidth in all 12 runs (e.g. 390/390, 1280/1280).
- Console errors: 0 in first and empty scenarios. The error scenario (?metric=bogus) logs the expected HTTP 400 network line only.
- favicon 404 found in first run; fixed with an inline `<link rel="icon" href="data:,">`.
- Stale/offline host chips and quota tiles: asserted in test/dash-page-behavior.test.ts (no extra host configured live).
