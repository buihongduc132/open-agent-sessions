# Design: OAS multi-machine v2 — synced small index (search local, bodies stay put)

Status: APPROVED 2026-12-07 (self-resolved per user goal; user picked option "a" in Slack)
Intention: `flow/intentions/2026-12-07-multi-machine.md` ([U1], [U2])
Supersedes: approach A of `2026-12-07-multi-machine.design.md` for LIST + SEARCH only. read/detail keep ssh passthrough.
Goal words: "implement them completely and also deployed and post progress into that slack channel"

## Requirement
- [U1] "make oas to have the multiple machine feat (like atuin)"
- [U2] "we are just sync indexing or embedding (like small / metadta) to be able to quickly search , but if the data not available in the host then we will accept that instead of trying to make it being the completed N copied everywhere"

## Root facts
- [E1] Merged v1 (`f677fa8`): `src/core/hosts.ts` has `runRemote`, `pullHost`, `pullHosts`, `mergeRows`, `readCache`, `writeCache` (0600, `~/.cache/oas/hosts/<name>.json`). list/search fan out over ssh at query time.
- [E2] Remote scan of a 9 GB store took 90 s (v1 design [E9]) → query-time search waits on the slowest host; offline host = only last list cache.
- [E3] Atuin model: each box keeps a local copy of the small records of all boxes; sync is a separate step; search is local.

## Self-resolved questions
- Q1 index vs embeddings? → v1 index = metadata + short text snippet. Embeddings excluded: `src/similarity/` vectors only compare with the same model on both boxes; [U2] says "indexing OR embedding", index alone meets "quickly search". Lowest effort (cite-strip).
- Q2 how to sync? → reuse v1 ssh pull: `oas sync` runs `oas session list --format json --local-only --all --with-snippet` on each host and writes the replica (the existing cache file). No server, no daemon on the remote side.
- Q3 when to sync? → `oas sync` command + scheduled run per box (installed by `ops/deploy/oas-host.sh`, user-level timer/cron, default every 10 min). list/search never wait on ssh by default.
- Q4 body not on this host? → `read/detail --host X`: try ssh; unreachable → error `session body lives on <host>, not synced (host unreachable)`. Accepted per [U2]; bodies never copied.

## Design
- Replica = `~/.cache/oas/hosts/<name>.json` rows `{host, agent, alias, id, title, created_at, updated_at, message_count, snippet}` + `synced_at`. Snippet ≤ 500 chars of first user + last assistant text, secrets-pattern redacted with the existing redaction helper if one exists, else first user text only.
- `oas sync [--host NAME]`: parallel pull per host with existing timeout; write replica on success; print per host `synced N rows in Xs` or `host X: unreachable, replica from <ts> kept`.
- list/search default: local scan + replica rows (no ssh). Rows from replica show `synced <age>`; `--fresh` = v1 live ssh fan-out (kept, not deleted).
- search over replica rows: match query against title + snippet (same matcher used for local summaries where possible).
- Deploy: `ops/deploy/oas-host.sh` also installs the sync schedule on the target and on local box; idempotent.

## Approaches (work-days incl. upkeep)
| # | Approach | Effort | Verdict |
|---|---|---|---|
| 1 | Local replica via `oas sync` over existing ssh + schedule | ~1.5-2 d | **CHOSEN**: reuses merged ssh + cache code |
| 2 | Central index store on the mesh | 4-6 d | rejected: new service + creds, not asked |
| 3 | Embedding sync | 3-4 d | rejected for v1: same-model constraint, not needed for "quickly search" |

## Gotchas
| # | Trigger → wrong result | Safeguard | Assertion |
|---|---|---|---|
| G1 | sync runs while list reads replica → torn JSON | write temp file + rename | test: concurrent read never parses partial file |
| G2 | snippet leaks secrets into another box | redact; cache mode 0600 | test: token-like string absent from replica |
| G3 | stale replica shown as live | `synced_at` age on rows; text suffix `(synced 3h ago)` | test |
| G4 | remote runs old oas without `--with-snippet` | fall back to rows without snippet, warn once | test: unknown flag → rows still stored |
| G5 | schedule duplicated on re-deploy | idempotent install (replace marker line) | test: deploy twice → one entry |
| G6 | `--fresh` + offline host | v1 behaviour (stderr warning, local rows intact) | existing v1 tests stay green |

## UI plan: none — CLI only (text/json output)
