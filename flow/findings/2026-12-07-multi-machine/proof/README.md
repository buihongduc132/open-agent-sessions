# oas multi-machine local proof

- Code under test: branch feat/multi-machine at 754a01c plus the stdout-flush fix in this commit (bin/oas)
- Local /health: n/a (CLI only, no server started)
- Host setup: main2 cannot run the new code yet, so host entry `main2` is a stand-in: ssh bhd-main4 (tailnet name, real ssh) running the worktree oas through a wrapper with its own config (agent hermes). Local config: agent opencode. Rows are distinguished by agent AND host tag.
- Regenerate: `proof/driver.sh` (configs in /tmp/oas-proof, not committed). Step 04 prints only metadata, no message content.

| # | Step | Snapshot | Result |
|---|------|----------|--------|
| 1 | list shows rows of both hosts with host column | 01-list-both-hosts-default-limit | PASS (2229 [main2] + 12 [main4]) |
| 2 | JSON rows carry `host` field | 02-list-json-host-field | PASS |
| 3 | --host main2 / local filter; unknown host errors | 03, 03b, 03c | PASS |
| 4 | read of a remote session via --host main2 | 04-read-remote-session | PASS (local miss shown in 04b) |
| 5 | unreachable host: stderr names it, local rows intact, exit 0 | 05, 05b | PASS (`host deadbox: unreachable`) |
| 6 | --local-only / OAS_NO_HOSTS never fan out | 06, 06b (0 ssh calls), 06c control (2 ssh calls) | PASS |

## Bug found and fixed by this proof
Remote pulls were truncated at 8192 bytes: bin/oas called `process.exit` right after `process.stdout.write`, which cuts piped output (ssh, `| cat`). Default `--limit 50` (~12 KB) and `--limit 0` returned "remote oas returned non-JSON output". Fix: blocking `writeSync` helper in bin/oas. Regression test: test/cli-large-stdout-pipe.test.ts (fails on old bin: 8192 bytes, passes on fix).

## Test status
- `bun test` 2175 pass, 12 fail. The same 12 fail on origin/main (5 files: cli-gap9-full-flag, datatype-mismatch, cli-gap11-project-scope, cli-session-list-routing, cli-gaps-edge-cases-4): pre-existing, host-data dependent.
- `bun run typecheck` clean.
