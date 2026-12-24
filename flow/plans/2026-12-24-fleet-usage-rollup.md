# Plan: `oas usage` — fleet quota, API cost and token rollup by host / provider / model / project / ticket / topic

- Method: `superpower-writing-plans` (brainstorm stage = agy thread 2026-12-21, design choice resolved below via `escalate-context` human-ask gate).
- Ticket: Slack C0C75U7D4AF thread 1797822876.093809. Source: C0C1KJ3T2KD p1797671086412049.
- Worktree: `/data/c4t/dev/bhd/oas-wt-usage`, branch `feat/oas-fleet-usage`, base `origin/main` 4981645.

## User words (verbatim)
- [U1] "OAS session list exposes session metadata. The CLI lacks a fleet rollup for “quota usage / api cost / token per project / ticket / topic” across bhd-* hosts."
- [U2] "Provide time-bounded CLI and JSON output by host, provider, model, project, ticket and topic."
- [U3] "Join workspace and session metadata with attributable request IDs, deduplicate retries and mirrored sessions, preserve unattributed rows."
- [U4] "Separate input, output, cached and reasoning tokens, measured spend, priced estimates and missing rates."
- [U5] "Include 5h/7d quota windows, reset times, capture timestamps and unavailable hosts."
- [U6] "Verify totals reconcile against source events with a duplicated session and missing cost."
- [U7] "Exclude prompts and secrets."
- [U8] (source thread) "find quota usage / api cost / token per project / ticket / topic in bhd-* machines (oas; if oas can't, add task in #C0C75U7D4AF)"

## Design decision (thread stopped here) — resolved, not asked
agy options: 1 direct adapters, 2 live external joins, 3 snapshot-in aggregator. Chosen: **3 (snapshot-in) for quota + ticket/topic; oas reads session stores itself**.
- [U5] says "capture timestamps": quota is a captured snapshot, not a live call. The quota-dashboard collector on bhd-main2 already captures 5h/7d windows every 5 min (`data/snapshot.json`, `pools[]`, `at`, `unavailable`). One capability = one owner: oas reads that file, never adds a second credentialed fetcher (option 1/2 would duplicate it and add creds to oas).
- [U3] "Join workspace and session metadata": session → Slack thread comes from the local app ledgers (`~/.local/state/app-*/ledger.sqlite3`, table `turns(session_id, channel, thread_ts)`) on each host. Thread → ticket number + topics comes from a board snapshot file (slack-board `https://bhd-main4.raven-tuatara.ts.net:18795/api/snapshot` JSON saved to `~/.cache/oas/board-snapshot.json` by `scripts/usage/pull-board.sh` (default path of `--board-snapshot`)). No live API in the rollup.
- Option 2 rejected: query-time coupling to tokens/rate limits, not asked.

## Contract (frozen before RED)
New module `src/usage/` (no edits to god files except 1 dispatch block in `bin/oas`).

Types: **`src/usage/types.ts` (committed with this plan, frozen)** — UsageEvent (granularity, cacheWrite1h), SourceTotal (raw / superseded / outOfWindow / undated / shipped / failed), UsagePayload, QuotaWindow, QuotaSnapshot, BoardSnapshot, TokenSums (sessionLevel), CostSums, UsageGroup, MissingRate, ReconcileSource, UsageReport (missingRates, attribution, reconcile.failedSources/complete), UsageArgError, exit codes.

Module API (frozen; RED imports exactly these):
- `src/usage/window.ts`: `parseUsageWindow(opts: {since?: string; until?: string}, now: Date): {since: string; until: string}` — ISO or `<n>m|h|d`; default since = now-7d, until = now; bad → `UsageArgError(token)`; since > until → UsageArgError.
- `src/usage/extract.ts` (each returns `{ events: UsageEvent[]; source: SourceTotal }`, window applied at source to request-level events only, session-level unfiltered; never throws — failure sets `source.failed`):
  - `extractClaudeUsage(files: string[], ctx: ExtractCtx)`
  - `extractCodexUsage(dbPath: string, ctx: ExtractCtx)` (threads table; rollout token_count when the rollout file exists, else session-level totalOnly)
  - `extractOpencodeUsage(dbPath: string, ctx: ExtractCtx)`
  - `extractPiUsage(files: string[], ctx: ExtractCtx)`
  - `extractHermesUsage(dbPath: string, ctx: ExtractCtx)`
  - `statsRowsToUsage(rows: AdapterSessionStats[], ctx: ExtractCtx)` (fallback, session-level)
  - `type ExtractCtx = { host: string; agent: string; alias: string; window: {since: string; until: string} }`
- `src/usage/dedupe.ts`: `dedupeEvents(events: UsageEvent[], requestSessions: Set<string>): { kept: UsageEvent[]; removed: UsageEvent[] }` — `requestSessions` = union of all payloads' `requestSessions` (pre-window), so a session-level mirror is removed even when every request event of that session fell outside the window.
- Extract functions also return `requestSessions: string[]` (pre-window keys).
- `src/usage/attribute.ts`: `readLedgerLinks(stateDir: string): { links: [string, string][]; files: number }` (globs `<stateDir>/app-*/ledger.sqlite3`); `readBoardSnapshot(path: string): BoardSnapshot | null`; `attributeTicket(sessionId, linksBySession: Map<string,string[]>, board: BoardSnapshot | null): { ticket: string | null; topic: string | null }`
- `src/usage/price.ts`: `loadPrices(): PriceTable` (vendored); `priceEvent(ev: UsageEvent, prices: PriceTable): { usd: number | null; missingKeys: string[] }`
- `src/usage/quota.ts`: `readQuotaSnapshot(path: string, host: string): QuotaSnapshot | null`
- `src/usage/rollup.ts`: `buildUsageReport(input: { payloads: UsagePayload[]; offline: {name: string; error: string}[]; groupBy: UsageAxis[]; window: {since: string; until: string}; board: BoardSnapshot | null; boardPath: string; prices: PriceTable; generatedAt: string }): UsageReport` (pure)
- Adapter wiring: `Adapter` and `AdapterHandle` (src/core/types.ts) gain optional `getUsage?(window: {since: string; until: string}): { events: UsageEvent[]; source: SourceTotal; requestSessions: string[] }` (host fields filled with "" by the adapter, stamped by the collector); claude/codex/opencode/pi/hermes adapters implement it via the extractors; registry passes it through. `collectLocalUsage` uses `getUsage` when present, else `getSessionStats` → `statsRowsToUsage`; it stamps `host` and unions every adapter's `requestSessions` into the payload; an adapter that throws → SourceTotal with `failed` set and zero amounts.
- `src/usage/collect.ts`: `collectLocalUsage(registry, host, window, opts?: { stateDir?: string; quotaPath?: string }): UsagePayload`; `collectFleetUsage(config, registry, window, opts?: { runRemote?; stateDir?; quotaPath? }): Promise<{ payloads: UsagePayload[]; offline: {name: string; error: string}[] }>`
- `src/cli/usage.ts`: `parseUsageArgs(opts): {groupBy, window-opts, format, localOnly, boardPath, quotaPath}`; `runUsage(argv, io?: {out, err}, deps?: { now?: Date; collect?: () => Promise<{payloads, offline}>; boardPath?: string }): Promise<number>`; `formatUsageText(r: UsageReport): string`.

Rules (rev 3, after @V REJECT a15e4973892f65e44 x2):
- R1 total = input + output + cacheRead + cacheWrite + reasoning + totalOnly. `cacheWrite1h` is a subset of cacheWrite (pricing only).
- R2 Granularity: every event has `granularity: "request" | "session"`. Request-level sources: claude (per `message.id`: `input_tokens`, `output_tokens - output_tokens_details.thinking_tokens`, reasoning = thinking_tokens, cache read/creation, cacheWrite1h = `cache_creation.ephemeral_1h_input_tokens`); codex rollout `event_msg/token_count` (per-turn delta of cumulative `total_token_usage`: input = input_tokens - cached_input_tokens, cacheRead = cached, cacheWrite = cache_write_input_tokens, output = output_tokens - reasoning_output_tokens, reasoning; ts = record timestamp; requestId = `${sessionId}#${turnIndex}`); opencode assistant message rows (`tokens.*`, `cost`, `providerID`, `modelID`, requestId = message id); pi assistant messages (`usage.*`, `usage.cost.total`, `message.provider`, requestId = `message.responseId` when set else `${sessionId}#${entry id}`). Session-level sources (flagged): hermes (`input`, `output = output_tokens - reasoning_tokens` clamped >= 0 since hermes output includes reasoning, `cache_read`, `cache_write`, `reasoning_tokens`, `billing_provider`, measured = `actual_cost_usd`), codex threads without a token_count rollout (`totalOnly = tokens_used`), and every other agent via `getSessionStats` (`totalOnly` when no kinds). Session-level ts = ended ?? started.
- R2b Window honesty: session-level events are windowed by ts but reported separately: every TokenSums gets `sessionLevel` (tokens from session-level events); text output marks them `~`. Never pro-rated.
- R3 provider: event provider if the source gives it, else by agent (claude→anthropic, codex→openai, gemini/antigravity→google, grok→xai), else null.
- R4 Dedup (`dedupeEvents`): request-level key = `${agent}|${requestId}` (claude message ids and opencode/pi-response ids are global; pi fallback and codex ids are session-scoped by construction). Session-level key = `${agent}|${sessionId}`. On collision keep the copy with the largest total (most complete); tie → earliest ts, then lexical host/alias. Cross-granularity: a session-level event is removed when the same `${agent}|${sessionId}` has request-level records on any host, judged from the pre-window `requestSessions` keys shipped in every payload (not from the filtered events). Removed copies → per-source `duplicates` bucket.
- R5 Window: `--since`/`--until` ISO or relative (`30m`,`24h`,`7d`); default since 7d, until now. At source (local or remote) only request-level events are window-filtered (identical copies share ts, so pre-dedup filtering is safe) and the dropped amounts go to `outOfWindow` / `undated`. Session-level events ship unfiltered; the rollup dedups first, then windows them (`rollupOutOfWindow` / `rollupUndated`).
- R5b Source accounting (non-circular): `SourceTotal.raw` = every usage record read from the store (claude: every assistant usage record including stream repeats; codex: every token_count delta + every no-rollout thread; hermes/opencode/pi: every row/message; fallback: every stats row). `superseded` = claude stream repeats (raw minus last record per message.id inside a file). Reconcile per source: `raw = superseded + outOfWindow + undated + duplicates + rollupOutOfWindow + rollupUndated + kept` on events, tokens and measuredUsd (|Δ| < 1e-6 for USD). Overall `ok` = every source ok AND kept.tokens = sum(group tokens) = totals.tokens.total. Failed stores / offline hosts in `failedSources`; `complete` = ok AND none failed.
- R6 Ticket/topic: sessionId → first ledger thread `channel:thread_ts` (ledger links shipped from each host); ticket = board `ticket_no` of that thread if in the board snapshot else the thread key; topic = first sorted `topic:*` tag (no tag → null). One event = one ticket, one topic (exact sums). Report `attribution: { ledgerLinks, ledgerFiles, boardPath, boardCapturedAt, boardAvailable }`; missing ledger or board → stderr warning line + field false/null.
- R6b Board refresh: `scripts/usage/pull-board.sh` writes `~/.cache/oas/board-snapshot.json` = `{capturedAt, url, threads:{id:{ticket, topics}}}` (only ids, ticket numbers, topic tag names — no text) atomically, mode 0600; installed as cron `*/30` (marker `# oas-board`) by `ops/deploy/oas-board-schedule.sh` on bhd-main2.
- R6c Claude stores: `withDefaultClaude` today adds only `.claude` + `.claude-clipwx`. For `oas usage` (and `oas stats`) it adds every `~/.claude*/projects` dir that exists (alias = dir suffix, `main` for `.claude`), one per real path, in addition to configured claude entries: a discovered store whose real path equals a configured entry's real path is skipped (counted once). So main2/main4 configs that list `claude:main` still get `.claude-2`, `.claude-beet`, `.claude-son`, etc. Stores found but not read are reported in `failedSources`.
- R7 Unattributed rows preserved: a null axis value groups under `"unattributed"`; never dropped; `unattributed` reports their tokens per axis.
- R8 Cost: measuredUsd when the agent reports cost > 0 (opencode `cost`, pi `usage.cost.total`, hermes `actual_cost_usd`); else estimate from vendored table (`src/usage/vendor/prices.json`: LiteLLM `model_prices_and_context_window.json` trimmed to keys input_cost_per_token, output_cost_per_token, cache_read_input_token_cost, cache_creation_input_token_cost, cache_creation_input_token_cost_above_1hr; pinned commit + sha256 in `SOURCE.md`); reasoning priced at output rate; 1h cache writes at the 1h rate (fallback 5m rate is a MISSING key, not silent). totalOnly, unknown model, or any needed key missing → unpriced. Report `missingRates: [{provider, model, missingKeys[], tokens, events}]`. Measured and estimated never summed together.
- R9 Quota: `usage.quota_snapshot` config / `--quota-snapshot`, default `~/Documents/Projects/bhd/agent-quota-dashboard/data/snapshot.json`. Each `pools[]` row → one window from its own `w` only (paired fields ignored); dedupe by (src, group, ref, w). Fields: provider=name, source=src, account=ref, window=w, leftPct=left, resetAt=reset, observedAt, stale. `capturedAt` = top-level `at`; `unavailable` copied. Missing/unreadable → `quota = null` + stderr line; fleet lists those hosts in `quota.unavailableHosts`.
- R10 Fleet: remote hosts from `hosts:` config, pulled with `<oas> usage --local-only --format events --since X --until Y` via the existing ssh runner (`src/stats/hosts.ts` exports it). Failure/timeout/non-JSON → host `offline` + error, run continues, host listed in `reconcile.failedSources`.
- R11 No prompts/secrets: events/links/board carry no text fields; test greps a fixture prompt + secret string out of the JSON and text output.
- R12 CLI: `oas usage [--since S] [--until U] [--group-by a,b,c (max 3, default project)] [--format json|text|events] [--local-only] [--board-snapshot FILE] [--quota-snapshot FILE]`. Exit 0 ok, 2 bad arg (one stderr line naming the token), 1 runtime failure.

Files:
- `ops/deploy/oas-board-schedule.sh`, `src/usage/types.ts`, `events.ts` (per-agent event extractors + fallback), `dedupe.ts`, `attribute.ts` (ledger + board), `price.ts`, `quota.ts`, `rollup.ts` (pure aggregate + reconcile), `collect.ts` (local + fleet), `src/cli/usage.ts`, `src/usage/vendor/{prices.json,SOURCE.md}`, `scripts/usage/{vendor-prices.ts,pull-board.sh}`.
- `bin/oas`: dispatch `usage` + help line. `src/stats/hosts.ts`: export `defaultRunRemote`.
- Tests: `test/usage/*.test.ts`.
- Docs: `USAGE.md` section `oas usage`.

## Tasks
1. RED (agent A, separate): `test/usage/` with hand-computed expected totals — claude duplicated session on 2 hosts + streamed retry (same message.id) + thinking split; codex rollout token_count deltas (input minus cached, output minus reasoning) and no-rollout totalOnly; hermes reasoning subtracted from output + actual cost; claude stream repeats counted in `superseded` and reconcile ok; remote payload with out-of-window request rows + unfiltered session rows reconciles; codex mirror with rollout on host A and without on host B counted once; stale mirror (older smaller copy of a session-level row on another host) deduped to the larger; pi entry ids colliding across 2 different sessions NOT deduped; quota pools with paired fields → no duplicate windows; reconcile identity by tokens/events/measuredUsd per source incl. a failed source (complete=false); missing cost (unknown model) listed in missingRates; 1h cache-write rate; session-level tokens flagged; attribution via fixture ledger sqlite + board snapshot, missing board → warning + boardAvailable false; unattributed preserved; CLI arg errors exit 2; text output has reconcile line; no fixture prompt/secret string in output; fleet offline host; codex request events all outside the window on host A + session copy inside the window on host B → counted 0 (removed as duplicate); `oas-hosts-config.sh` with one peer group, two groups, and repeat run (idempotent); claude store discovery of `~/.claude-x/projects` + symlinked duplicate counted once + discovery still runs when config lists `claude:main`; `collectLocalUsage` with a fake adapter whose `getUsage` returns requestSessions → payload.requestSessions contains them, and the codex out-of-window mirror case run end-to-end through collectLocalUsage → buildUsageReport counts 0. Commit RED.
2. GREEN (agent B = me, different from A): implement files above until RED passes; full suite in pueue (`oas:test`, ≤4 parallel).
3. @V on work.
4. Merge to main via PR, rerun tests on main.
5. Deploy from a clean worktree at origin/main (hub = bhd-main2, peers main4 + pad1):
   a. main2: `ops/deploy/oas-host.sh bhd-main2` is NOT used (its step 4 rewrites peer blocks). Instead `ssh bhd-main2 'OAS_INSTALL_DIR=$HOME/.oas OAS_BIN_DIR=$HOME/.oas/bin bash -s' < scripts/install.sh`, then `~/.oas/bin/oas --version` sha = origin/main.
   b. main4 and pad1: same install.sh line (main4 locally, pad1 over ssh) into `~/.oas`; sha check each. Shared primary checkout and `~/.local/bin/oas` untouched.
   c. `ops/deploy/oas-hosts-config.sh` gains repeatable `--peer NAME --peer-ssh DEST --peer-oas ABS` groups (backward compatible with one group); run `--ssh bhd-main2 --peer main4 --peer-ssh bhd-main4 --peer-oas /home/bhd/.oas/bin/oas --peer pad1 --peer-ssh bhd-pad1 --peer-oas /home/bhd/.oas/bin/oas`. main4's own block untouched.
   d. `ops/deploy/oas-board-schedule.sh bhd-main2` + one manual run of the board pull.
6. Live proof on bhd-main2: `~/.oas/bin/oas usage --since 24h --group-by host,provider --format text` and `--group-by project,ticket` JSON; show reconcile ok, quota windows with capturedAt, unavailable hosts.

## DONE / acceptance
- A1 [U2] `oas usage` JSON + text, every axis of 6 accepted, time-bounded.
- A2 [U3] dedup counts > 0 on fixture duplicated session + retry; unattributed group present.
- A3 [U4] token kinds separate; measured/estimated/unpriced separate.
- A4 [U5] quota windows 5h/7d with resetAt, capturedAt; offline host and snapshot-less hosts listed.
- A5 [U6] reconcile.ok true on fixture and on live run.
- A6 [U7] no prompt/secret text in output (test).
- A7 merged to main, deployed bhd-main2 + bhd-main4 + bhd-pad1 sha = origin/main, board cron on main2, live proof posted with main4 and pad1 live, ticket/topic non-empty, boardCapturedAt and quota capturedAt within 30 min.

## Failure modes
- F1 claude store huge → per-file event cache (rowcache keyed by fingerprint) + skip files with mtime < since.
- F2 remote host still on old oas (no `usage` cmd) → host `offline` with "unknown command" error, run continues.
- F3 dashboard snapshot schema drift → parse defensively; bad file → quota null + stderr line.
- F4 price table model-name misses → unpriced, visible, never silent zero.

## Rollback
- Merge a revert commit to main. Then run the same install.sh line as Task 5a/5b on main2, main4 and pad1 (installer follows OAS_BRANCH=main head) and check each `~/.oas/bin/oas --version` sha = reverted origin/main. `oas-host.sh` is never used.
- main2 peer block: keep it (main4 + pad1 `~/.oas` installs stay valid for `oas stats`/`sync`). To restore the old single-peer block: `oas-hosts-config.sh --ssh bhd-main2 --peer main4 --peer-ssh bhd-main4 --peer-oas /home/bhd/.local/bin/oas`.
- Board cron: `ops/deploy/oas-board-schedule.sh --remove bhd-main2`. New command only; existing commands untouched.

## Verification signals
- `bun test test/usage` green; full suite no new failures vs main baseline; live run reconcile.ok=true, hosts listed, quota capturedAt within 10 min.

## Signoff
- @V plan rev1: REJECT (a15e4973892f65e44, 10 defects) → rev2 addresses all 10
- @V plan rev2: REJECT (6 defects: frozen types, claude stream repeats in reconcile, remote window identity, hermes reasoning double count, codex cross-granularity mirror, main4 deploy) → rev3 addresses all 6
- @V plan rev3: REJECT (rollback used oas-host.sh; cross-granularity dedup blind to out-of-window request events) → rev4 fixes both + non-blocking (claude store discovery, --peer RED)
- @V plan rev4: REJECT (getUsage signature dropped requestSessions) → rev5 fixes + R6c runs discovery beside configured claude entries
- @V plan rev5: APPROVE (agent a15e4973892f65e44): "APPROVE (plan rev5, commit `5d96ed0`)."

## Amendment A1 (after @V work review REJECT of 4b53fce, agent a15e4973892f65e44)
- A1.1 Every configured adapter appears in `sources`. Adapter with neither `getUsage` nor `getSessionStats` → SourceTotal with zero amounts and `failed` = broken-adapter error (version `0.0.0-broken`: message from its sync `listSessionsByTimeRange` throw) or `"no usage reader for <agent>"` (gemini, antigravity).
- A1.2 zcode gets request-level `getUsage` from table `model_usage` (one event per row id; `input = input_tokens - cache_read - cache_creation` (>= 0), `output = output_tokens - reasoning_tokens` (>= 0), reasoning, cacheRead, cacheWrite, provider = `provider_id` without `account:` prefix and plan suffix → first `-` token (e.g. `account:zai-individual-coding-plan` → `zai`), model = `model_id`, ts = completed_at ?? started_at (ms), project from `session.directory`). API: `extractZcodeUsageFromDb(db, ctx, label?)`, `extractZcodeUsage(dbPath, ctx)` in src/usage/extract.ts. DB errors → failed source.
- A1.3 Claude cache identity: an entry also stores `head` (sha1 of the first min(4096, size) bytes) and `tail` (sha1 of the 4096 bytes before `offset`, or fewer). Both are verified before appending; a mismatch reads the file from 0.
- A1.4 Strict CLI args: `parseUsageArgs` rejects unknown option keys (allowed: since, until, group-by, format, local-only, board-snapshot, quota-snapshot, help, h) → UsageArgError(token = the key); a value flag given without a value (boolean) → UsageArgError(token = `--<flag>`). So `--sinse 24h`, bare `--since`, `--since -24h` exit 2.
- A1.5 `oas --help`: the `usage` lines sit after the `stats` flag lines.
- A1.6 pi default store: `resolvePiPath` default = `~/.pi/agent/sessions` when it exists, else `~/.pi/sessions` (configured path unchanged).
- A1.7 Live proof states: zcode rows, pi path, one default 7-day fleet run.
- RED for A1.1-A1.4, A1.6 by a separate agent before GREEN.

## Amendment A2 (agy/gemini readers; A1.1 showed them as "no usage reader" on main4 = 145 agy transcripts in 7d unread)
- A2.1 `extractAntigravityUsage(root, ctx)`: files `<root>/brain/<sid>/.system_generated/logs/transcript_full.jsonl` (else `transcript.jsonl`), `sid` matching `^[a-f0-9-]{32,36}$`, mtime-skip before `since`. Lines holding `"input_tokens"`: one request event per `step_index` (last line of a step wins, earlier = `superseded`); requestId `${sid}#${step_index}`; ts `created_at`; model `model` ?? null; provider by model name (gemini→google, claude→anthropic, gpt→openai, else null); input `input_tokens`, output `output_tokens`, cacheRead `cache_read_tokens`, cacheWrite `cache_write_tokens`, reasoning 0, measured null; project = basename of the first `workspace_uris` file URI in `<root>/conversation_summaries.db` table `conversation_summaries(conversation_id, workspace_uris)` (missing DB → null).
- A2.2 `extractGeminiUsage(root, ctx)`: files `<root>/*/chats/*.json` (`{sessionId, messages:[...]}`) and `*.jsonl` (header line `{sessionId}`, then message lines); messages with `tokens {input, output, cached, thoughts, tool}` → request event: input = input - cached + tool (>= 0), output = output, reasoning = thoughts, cacheRead = cached, cacheWrite 0; requestId = message `id` ?? `${sessionId}#${index}`; ts `timestamp`; model `model`; provider google; project = the `<root>/<dir>` name.
- A2.3 Adapters gemini + antigravity expose `getUsage` over their resolved root.
- A2.4 `discoverAntigravityStores(home, config)` (collect.ts): every `<home>/.gemini/antigravity*` dir holding `brain/` → `{agent:"antigravity", alias:<dir name>, enabled:true, path}` to APPEND, skipping real paths already configured (a configured antigravity entry without `path` = `<home>/.gemini/antigravity`). `loadUsageRuntime` appends them.
- RED for A2.1-A2.4 by a separate agent before GREEN.

## Amendment A3 (after @V work review REJECT of d3af2d8, agent a15e4973892f65e44: hermes profile DBs unread; main4 7d main DB ~221M vs profiles +408M, main2 main DB 0 vs profiles 78M)
- A3.1 hermes factory (`src/core/agent-factories.ts`) passes a configured `path` (leading `~` expanded to home) as `dbPath`; no `path` = `~/.hermes/state.db` (unchanged).
- A3.2 `discoverHermesStores(home, config)` (collect.ts): every `<home>/.hermes/profiles/<name>/state.db` file → `{agent:"hermes", alias:"hermes-<name>", enabled:true, path}` to APPEND, sorted by name, one per real path, skipping real paths already configured (a configured hermes entry without `path` = `<home>/.hermes/state.db`). `loadUsageRuntime` appends them; alias clash → `-store` suffix (same as claude/agy).
- A3.3 A broken profile DB (not SQLite / wrong schema) → its source in `failedSources`; other profiles still counted.
- A3.4 A session present in the main DB and in a profile DB (mirror) is counted once (existing `hermes|sessionId` dedup); `duplicates` reflects it; reconcile ok.
- RED for A3.1-A3.4 by a separate agent before GREEN.

## Work signoff
- @V work REJECT 4b53fce → A1; REJECT d3af2d8 (hermes profile DBs) → A3.
- @V work APPROVE (agent a15e4973892f65e44): "APPROVE (HEAD `7bf7b82`) to merge PR #82." Merged cd78947.
- @V live APPROVE (agent a15e4973892f65e44): "APPROVE (live deployment, `cd78947`)." Proof: 7d fleet run on main2, 3/3 hosts live, ok + complete, 38.49B tokens.
- Stated limits: estimate is a lower bound (4.33B unpriced, mostly agy rows with no model); 46% tokens no ticket, 72% no topic; mirrored session host = tie-break; quota from main2 only; zero-token sessions unmarked; pad1 hand-made config (gemini disabled, in _STATE.md); 9 quota windows have no resetAt in the source snapshot.
