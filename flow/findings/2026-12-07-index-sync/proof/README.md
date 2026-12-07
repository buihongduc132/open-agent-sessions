# oas index-sync local proof

- Code under test: branch feat/index-sync at 76ac3a2
- Local /health: n/a (CLI only, no server started)
- Host setup: main2 has no oas yet, so host entry `main2` is a stand-in: ssh bhd-main4 (tailnet name, real ssh) running the worktree oas via wrapper with its own config (agent hermes). Local config: agent opencode. ssh to localhost fails (host key changed), so bhd-main4 is used.
- Offline simulation: second config renames the ssh host to bhd-deadhost-nosuch and an ssh shim in PATH logs every call and exits 255.
- Schedule step uses a file-backed crontab shim: the real user crontab is untouched (deploy scripts are the lead's job).
- Regenerate: `proof/driver.sh` (setup in /tmp/oas-idx, not committed). Outputs are metadata only.

| # | Step | Snapshot | Result |
|---|------|----------|--------|
| 1 | `oas sync` writes replica: 2231 rows, synced_at ts, file 0600 (dir 0700) | 01 | PASS |
| 2 | `session list` returns remote rows, 0 ssh calls, 0.37s, "synced 0m ago" | 02 | PASS |
| 3 | `session search` title hit on remote rows, 0 ssh calls | 03 | PASS |
| 4 | snippet hit: "deliverable" in 0 titles, 2 remote hits via snippet, 0 ssh calls | 04 | PASS |
| 5 | offline (dead ssh host + failing shim): list/search from replica, 0 ssh calls; aged replica shows "synced 3h ago"; --fresh control calls ssh and warns "host main2: unreachable" | 05, 05b, 05c | PASS |
| 6 | read --host on unreachable host: stderr "session body lives on main2, not synced (host unreachable)", exit 1; reachable control reads 1 message | 06, 06b | PASS |
| 7 | --fresh keeps v1 live fan-out: 1 ssh call, rows without "synced" marker | 07, 07b | PASS |
| 8 | schedule script run twice: 1 "# oas-sync" cron line | 08 | PASS |

## Notes
- Step 04 first sync snippet counts varied between runs (197 then 388 rows with snippet on the same data); not investigated here.
- Live (`--fresh`) search on the hermes stand-in remote returns 0 hits for any term (v1 adapter behaviour); step 07b uses a local-hit term and counts the ssh call.
