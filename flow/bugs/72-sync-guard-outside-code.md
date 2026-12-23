# BR-2 (#72) sync overlap guard only in the cron line; no backoff
- Size: mid · Status: wip
- Affected: src/core/index-sync.ts syncHost, `oas sync`
- Other cases: `session list --fresh` also pulls live (user-initiated, left as is)
- Plan: flow/plans/2026-12-23-oas72-sync-lock-backoff.md · Worktree: /data/c4t/dev/worktrees/oas-72-sync-lock
