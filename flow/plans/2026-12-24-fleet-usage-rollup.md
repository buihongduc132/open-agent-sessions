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

`src/usage/types.ts`
```ts
export type UsageAxis = "host" | "provider" | "model" | "project" | "ticket" | "topic";
export const USAGE_AXES: readonly UsageAxis[];            // order above
export interface UsageEvent {
  host: string; agent: string; alias: string; sessionId: string;
  requestId: string | null;   // provider request/message id; null = session-level total
  ts: string | null;          // ISO
  provider: string | null; model: string | null; project: string | null;
  input: number | null;       // non-cached input
  output: number | null;      // visible output, reasoning EXCLUDED
  cacheRead: number | null; cacheWrite: number | null;
  reasoning: number | null;
  totalOnly: number | null;   // set only when the source gives a total without kinds (then the kinds are null)
  measuredUsd: number | null; // cost reported by the agent itself (> 0 only)
}
export interface UsagePayload {  // `oas usage --local-only --format events` (remote pull shape)
  host: string; events: UsageEvent[]; links: [string, string][]; quota: QuotaSnapshot | null;
}
export interface QuotaWindow { host: string; provider: string; source: string; account: string | null;
  window: "5h" | "7d" | string; leftPct: number | null; resetAt: string | null; observedAt: string | null; stale: boolean; }
export interface QuotaSnapshot { host: string; capturedAt: string | null; path: string; windows: QuotaWindow[]; unavailable: Record<string, number>; }
export interface TokenSums { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; totalOnly: number; total: number; }
export interface CostSums { measuredUsd: number; estimatedUsd: number; unpricedTokens: number; unpricedEvents: number; }
export interface UsageGroup { key: Partial<Record<UsageAxis, string>>; events: number; sessions: number; tokens: TokenSums; cost: CostSums; }
export interface UsageReport {
  window: { since: string; until: string }; generatedAt: string; groupBy: UsageAxis[];
  groups: UsageGroup[]; totals: UsageGroup;      // totals.key = {}
  unattributed: Record<"project" | "ticket" | "topic", number>; // tokens with null axis value
  reconcile: { sourceEvents: number; duplicatesRemoved: number; outOfWindow: number; undated: number; keptEvents: number;
               keptTokens: number; groupTokens: number; ok: boolean };
  hosts: { name: string; state: "live" | "offline"; error?: string }[];
  quota: { snapshots: QuotaSnapshot[]; unavailableHosts: string[] };
}
```
Rules (rev 2, after @V REJECT a15e4973892f65e44):
- R1 total = input + output + cacheRead + cacheWrite + reasoning + totalOnly. `cacheWrite1h` is a subset of cacheWrite (pricing only).
- R2 Granularity: every event has `granularity: "request" | "session"`. Request-level sources: claude (per `message.id`: `input_tokens`, `output_tokens - output_tokens_details.thinking_tokens`, reasoning = thinking_tokens, cache read/creation, cacheWrite1h = `cache_creation.ephemeral_1h_input_tokens`); codex rollout `event_msg/token_count` (per-turn delta of cumulative `total_token_usage`: input = input_tokens - cached_input_tokens, cacheRead = cached, cacheWrite = cache_write_input_tokens, output = output_tokens - reasoning_output_tokens, reasoning; ts = record timestamp; requestId = `${sessionId}#${turnIndex}`); opencode assistant message rows (`tokens.*`, `cost`, `providerID`, `modelID`, requestId = message id); pi assistant messages (`usage.*`, `usage.cost.total`, `message.provider`, requestId = `message.responseId` when set else `${sessionId}#${entry id}`). Session-level sources (flagged): hermes (`input/output/cache_read/cache_write/reasoning_tokens`, `billing_provider`, measured = `actual_cost_usd`), codex threads without a token_count rollout (`totalOnly = tokens_used`), and every other agent via `getSessionStats` (`totalOnly` when no kinds). Session-level ts = ended ?? started.
- R2b Window honesty: session-level events are windowed by ts but reported separately: every TokenSums gets `sessionLevel` (tokens from session-level events); text output marks them `~`. Never pro-rated.
- R3 provider: event provider if the source gives it, else by agent (claude→anthropic, codex→openai, gemini/antigravity→google, grok→xai), else null.
- R4 Dedup (`dedupeEvents`): request-level key = `${agent}|${requestId}` (claude message ids and opencode/pi-response ids are global; pi fallback and codex ids are session-scoped by construction). Session-level key = `${agent}|${sessionId}`. On collision keep the copy with the largest total (most complete); tie → earliest ts, then lexical host/alias. Removed copies → `duplicatesRemoved` + their tokens.
- R5 Window: `--since`/`--until` ISO or relative (`30m`,`24h`,`7d`); default since 7d, until now. Remote hosts filter by window themselves and send their own source accounting.
- R5b Source accounting (non-circular reconcile): each extractor run produces per `host/agent:alias` a `SourceTotal { events, tokens, measuredUsd, failed: string|null }` computed from the raw source rows BEFORE any dedup/window, independent of the rollup path (extractor sums the store values directly; e.g. claude sums usage records, hermes sums the sessions columns). Remote payload carries its SourceTotals computed on the remote. Rollup reconcile per source key and overall: `source.tokens = duplicateTokens + outOfWindowTokens + undatedTokens + keptTokens` and same for events and measuredUsd; `ok` = all identities hold AND sum(groups) = totals. Failed adapters/stores and offline hosts listed in `reconcile.failedSources`; `ok` stays true only about what was read, and `complete` = ok AND no failed sources.
- R6 Ticket/topic: sessionId → first ledger thread `channel:thread_ts` (ledger links shipped from each host); ticket = board `ticket_no` of that thread if in the board snapshot else the thread key; topic = first sorted `topic:*` tag (no tag → null). One event = one ticket, one topic (exact sums). Report `attribution: { ledgerLinks, ledgerFiles, boardPath, boardCapturedAt, boardAvailable }`; missing ledger or board → stderr warning line + field false/null.
- R6b Board refresh: `scripts/usage/pull-board.sh` writes `~/.cache/oas/board-snapshot.json` = `{capturedAt, url, threads:{id:{ticket, topics}}}` (only ids, ticket numbers, topic tag names — no text) atomically, mode 0600; installed as cron `*/30` (marker `# oas-board`) by `ops/deploy/oas-board-schedule.sh` on bhd-main2.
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
1. RED (agent A, separate): `test/usage/` with hand-computed expected totals — claude duplicated session on 2 hosts + streamed retry (same message.id) + thinking split; codex rollout token_count deltas (input minus cached, output minus reasoning) and no-rollout totalOnly; hermes reasoning + actual cost; stale mirror (older smaller copy of a session-level row on another host) deduped to the larger; pi entry ids colliding across 2 different sessions NOT deduped; quota pools with paired fields → no duplicate windows; reconcile identity by tokens/events/measuredUsd per source incl. a failed source (complete=false); missing cost (unknown model) listed in missingRates; 1h cache-write rate; session-level tokens flagged; attribution via fixture ledger sqlite + board snapshot, missing board → warning + boardAvailable false; unattributed preserved; CLI arg errors exit 2; text output has reconcile line; no fixture prompt/secret string in output; fleet offline host. Commit RED.
2. GREEN (agent B = me, different from A): implement files above until RED passes; full suite in pueue (`oas:test`, ≤4 parallel).
3. @V on work.
4. Merge to main via PR, rerun tests on main.
5. Deploy from a clean worktree at origin/main: `ops/deploy/oas-host.sh bhd-main2` and `ops/deploy/oas-host.sh bhd-main4` (separate `~/.oas` install on main4, sha check each); main2's managed hosts block points main4 to `~/.oas/bin/oas` (oas-host.sh step 4). Then `ops/deploy/oas-board-schedule.sh bhd-main2` + one manual run. Shared primary checkout untouched.
6. Live proof on bhd-main2: `~/.oas/bin/oas usage --since 24h --group-by host,provider --format text` and `--group-by project,ticket` JSON; show reconcile ok, quota windows with capturedAt, unavailable hosts.

## DONE / acceptance
- A1 [U2] `oas usage` JSON + text, every axis of 6 accepted, time-bounded.
- A2 [U3] dedup counts > 0 on fixture duplicated session + retry; unattributed group present.
- A3 [U4] token kinds separate; measured/estimated/unpriced separate.
- A4 [U5] quota windows 5h/7d with resetAt, capturedAt; offline host and snapshot-less hosts listed.
- A5 [U6] reconcile.ok true on fixture and on live run.
- A6 [U7] no prompt/secret text in output (test).
- A7 merged to main, deployed bhd-main2 + bhd-main4 sha = origin/main, board cron on main2, live proof posted with main4 live, ticket/topic non-empty, boardCapturedAt and quota capturedAt within 30 min.

## Failure modes
- F1 claude store huge → per-file event cache (rowcache keyed by fingerprint) + skip files with mtime < since.
- F2 remote host still on old oas (no `usage` cmd) → host `offline` with "unknown command" error, run continues.
- F3 dashboard snapshot schema drift → parse defensively; bad file → quota null + stderr line.
- F4 price table model-name misses → unpriced, visible, never silent zero.

## Rollback
- Merge a revert commit to main, then redeploy origin/main with `ops/deploy/oas-host.sh <host>` on main2 + main4 (installer follows OAS_BRANCH head; no sha pin). Remove board cron by deleting the `# oas-board` line (script `--remove`). New command only; existing commands untouched.

## Verification signals
- `bun test test/usage` green; full suite no new failures vs main baseline; live run reconcile.ok=true, hosts listed, quota capturedAt within 10 min.

## Signoff
- @V plan rev1: REJECT (a15e4973892f65e44, 10 defects) → rev2 addresses all 10
- @V plan rev2: pending
