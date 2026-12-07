# oas dash local proof (abw / agent-browser, Chrome)
- commit: b057426 (feat/oas-dashboard, worktree /data/c4t/dev/worktrees/oas-dashboard)
- local /health (/healthz): `{"sha":"b057426","refreshedAt":"2026-12-07T12:53:51.570Z","ok":true}`
- server 1: repo config, no quota, loopback port 54163. server 2: temp config in /tmp/oasproof (quota caps + fake host ghost-host with cached snapshot).
- run log: _run.log; script: abw session `oasproof`, headless Chrome

| Step | Result | Evidence |
|---|---|---|
| 1 Page loads, real numbers, no SIM | PASS | s1-load.snapshot.txt: 6715 sessions, claude 3587 / 221.3M~; "SIM" absent; s1-load-light.png |
| 2 Group-by axis x stat x cross-axis | PASS | s2-groupby-model-agent (Model\|Agent\|Sessions\|Tokens\|Tool calls, 25 rows); s2-groupby-project-host (Project\|Host, 607 rows) |
| 3a Filter agent | PASS | 6715 -> 2231 sessions (hermes), s3-filter-agent |
| 3b Filter project | PASS | 6715 -> 841, s3-filter-project |
| 3c Filter model | PASS | 6715 -> 1768 (claude-sonnet-5-5), s3-filter-model |
| 3d Filter machine | PASS | 6717 -> 2 (ghost-host), s3-filter-host |
| 3e Filter date | FAIL | no date control exists in page.html; axes/where = project, agent, model, host only; s3-filter-date shows no date UI |
| 4a Quota tile with cap | PASS | "2.1M / 5B tokens this day", "192 / 2000 sessions this week" (s4-quota-capped) |
| 4b Quota tile no cap | PASS | "No cap set" (s4-quota-nocap) |
| 5 Host chips incl stale | PASS | live "bhd-main4 · 1 min ago"; stale "ghost-host · offline · cached 2 d ago" (s5-host-chips) |
| 6 Dark + light screenshots | PASS | s6-theme-light.png (bg rgb(255,255,255)), s6-theme-dark.png (bg rgb(1,1,2)) |

Overall: BLOCKED on step 3e (date filter not implemented).
