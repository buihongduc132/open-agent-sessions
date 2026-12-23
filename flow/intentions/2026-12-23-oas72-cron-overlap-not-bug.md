# Not a bug: cron-vs-cron overlap (part of #72)
- Chain (b): 2026-12-07-index-sync plan T7: cron line uses `flock -n -E 0`, so an overlapping cron run skips.
- Live: main4 and main2 crontab logs show that flock. The 2026-12-08 stack came from remote orphans (PR #70).
