# oas dash local proof (agent-browser, headless Chrome)
- commit: 1911643 (feat/oas-dashboard, worktree /data/c4t/dev/worktrees/oas-dashboard)
- local /healthz: `{"sha":"1911643","refreshedAt":"2026-12-07T13:00:14.432Z","ok":true}`
- server 1: repo config, no quota (loopback). server 2: temp config in /tmp/oasproof (quota caps + fake host ghost-host with cached snapshot). Both stopped after run.
- No date/time-range filter by design (fixed all-time view, OE2 stripped): not tested.
- run log: _run.log

| Step | Result | Evidence |
|---|---|---|
| 1 Page loads, real numbers, no SIM | PASS | s1-load.snapshot.txt: 6717 sessions, claude 3589; SIM absent; s1-load-light.png |
| 2a Group-by model x agent, stats sessions/tokens/tools | PASS | s2-groupby-model-agent (25 rows, headers Model\|Agent\|Sessions\|Tokens\|Tool calls) |
| 2b Group-by project x host | PASS | s2-groupby-project-host (607 rows) |
| 3a Filter agent | PASS | 6717 -> 2231 (hermes) |
| 3b Filter project | PASS | 6717 -> 841 |
| 3c Filter model | PASS | 6717 -> 1770 (claude-sonnet-5-5) |
| 3d Filter machine/host | PASS | 6719 -> 2 (ghost-host) |
| 4a Quota tile with cap | PASS | "2.1M / 5B tokens this day", "194 / 2000 sessions this week" |
| 4b Quota tile no cap | PASS | "No cap set" |
| 5 Host chips incl stale | PASS | "bhd-main4 · just now"; "ghost-host · offline · cached 2 d ago" |
| 6 Dark + light screenshots | PASS | s6-theme-light.png (bg rgb(255,255,255)), s6-theme-dark.png (bg rgb(1,1,2)) |

Overall: ALL PASS.
