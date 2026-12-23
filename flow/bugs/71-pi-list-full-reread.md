# BR-1 (#71) pi list re-reads all session files
- Size: mid · Status: wip
- Affected: src/adapters/pi.ts (listSessions, searchSessions), `session list`, `oas sync` to bhd-main2
- Other cases: codex JSONL fallback and claude also re-read on list (claude 3 s, sqlite codex in use: not affected today)
- Plan: flow/plans/2026-12-23-oas71-pi-list-cache.md · Worktree: /data/c4t/dev/worktrees/oas-71-pi-cache
