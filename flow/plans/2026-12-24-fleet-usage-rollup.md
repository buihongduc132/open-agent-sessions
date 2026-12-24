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
Rules:
- R1 total = input + output + cacheRead + cacheWrite + reasoning + totalOnly.
- R2 Normalisation per source: claude `output = output_tokens - output_tokens_details.thinking_tokens`, `reasoning = thinking_tokens`, requestId = `message.id` (streamed repeats keep last usage); opencode per assistant message row: `tokens.{input,output,reasoning,cache.read,cache.write}`, `cost`, `providerID`, `modelID`, requestId = message id; pi per assistant message: `usage.{input,output,cacheRead,cacheWrite}`, `usage.cost.total`, `message.provider`, requestId = entry `id`; every other agent (codex, hermes, zcode, grok, gemini, antigravity, acpx): one session-level event from existing `getSessionStats` row, requestId null, ts = ended ?? started, kinds from the row, `totalOnly` = row total when no kinds.
- R3 provider: event provider if the source gives it, else by agent (claude→anthropic, codex→openai, gemini/antigravity→google, grok→xai), else null.
- R4 Dedup (`dedupeEvents`): key = `${agent}|${requestId}` when requestId set; else `${agent}|${sessionId}|${ts}|${total}`. Keep the earliest ts (tie: lexical host, alias, sessionId). Mirrored session (same session on two hosts/aliases) and retries/resume copies drop out; count = `duplicatesRemoved`.
- R5 Window: `--since`/`--until` ISO or relative (`30m`,`24h`,`7d`); default since 7d, until now. Window applied after dedup. ts null → `undated`, excluded, counted. Reconcile: `sourceEvents = duplicatesRemoved + outOfWindow + undated + keptEvents`; `ok` = that identity holds AND `keptTokens === groupTokens === totals.tokens.total`.
- R6 Ticket/topic: sessionId → first ledger thread `channel:thread_ts`; ticket = board `ticket_no` of that thread if in board snapshot else the thread key; topic = first sorted `topic:*` tag of the thread (no tag → null). Never splits an event across topics (sum stays exact).
- R7 Unattributed rows preserved: a null axis value groups under key value `"unattributed"`; never dropped; `unattributed` reports their tokens per axis.
- R8 Cost: measuredUsd when the agent reports cost > 0 (opencode `cost`, pi `usage.cost.total`); else estimate from vendored price table (`src/usage/vendor/prices.json`, LiteLLM `model_prices_and_context_window.json` trimmed to 4 cost keys, pinned commit + sha256 in `src/usage/vendor/SOURCE.md`); reasoning priced at output rate; totalOnly or unknown model or missing needed key → unpricedTokens/unpricedEvents. Measured and estimated never summed together.
- R9 Quota: `usage.quota_snapshot` config path, default `~/Documents/Projects/bhd/agent-quota-dashboard/data/snapshot.json`. Each `pools[]` item → window `w` (`left`, `reset`, `observedAt`, `stale`, `ref`) plus its paired window (`pairedWindow`, `pairedLeft`, `pairedReset`). `capturedAt` = top-level `at`. `unavailable` copied. Missing/unreadable file → `quota = null` for that host; fleet lists hosts with no snapshot in `quota.unavailableHosts`.
- R10 Fleet: remote hosts from `hosts:` config, pulled with `<oas> usage --local-only --format events --since X --until Y` over the existing ssh runner (`src/stats/hosts.ts` runner exported, not copied). Failure/timeout/non-JSON → host `offline` with error, rows absent, run continues.
- R11 No prompts/secrets: events carry no text fields; JSON output contains no message content (test greps a fixture secret/prompt string out of the output).
- R12 CLI: `oas usage [--since S] [--until U] [--group-by a,b,c (max 3, default project)] [--format json|text|events] [--local-only] [--board-snapshot FILE] [--quota-snapshot FILE]`. Exit 0 ok, 2 bad arg (one stderr line naming token), 1 runtime failure. Text = table (group keys, input, output, cacheRead, cacheWrite, reasoning, totalOnly, total, measured $, estimated $, unpriced tok) + total line + reconcile line + quota table + hosts line.

Files:
- `src/usage/types.ts`, `events.ts` (per-agent event extractors + fallback), `dedupe.ts`, `attribute.ts` (ledger + board), `price.ts`, `quota.ts`, `rollup.ts` (pure aggregate + reconcile), `collect.ts` (local + fleet), `src/cli/usage.ts`, `src/usage/vendor/{prices.json,SOURCE.md}`, `scripts/usage/{vendor-prices.ts,pull-board.sh}`.
- `bin/oas`: dispatch `usage` + help line. `src/stats/hosts.ts`: export `defaultRunRemote`.
- Tests: `test/usage/*.test.ts`.
- Docs: `USAGE.md` section `oas usage`.

## Tasks
1. RED (agent A, separate): `test/usage/` — rollup reconcile with a duplicated session (same claude session on 2 hosts) + a retry (same requestId twice) + an event with missing cost (unknown model) + totalOnly codex row + undated + out-of-window; attribution via fixture ledger sqlite + board snapshot; unattributed preserved; price estimate vs measured separation; quota snapshot parse + missing file → unavailable host; CLI arg errors exit 2; text format contains reconcile line; no fixture prompt/secret string in JSON output; fleet offline host. Commit RED.
2. GREEN (agent B = me, different from A): implement files above until RED passes; full suite in pueue (`oas:test`, ≤4 parallel).
3. @V on work.
4. Merge to main via PR, rerun tests on main.
5. Deploy: from a clean worktree at origin/main → `ops/deploy/oas-host.sh bhd-main2` (sha check). main4 `oas` symlink = primary checkout → fast-forward is NOT done by me (shared checkout); remote pull from main2 → main4 uses main4's `oas` path in main2 config.
6. Live proof on bhd-main2: `~/.oas/bin/oas usage --since 24h --group-by host,provider --format text` and `--group-by project,ticket` JSON; show reconcile ok, quota windows with capturedAt, unavailable hosts.

## DONE / acceptance
- A1 [U2] `oas usage` JSON + text, every axis of 6 accepted, time-bounded.
- A2 [U3] dedup counts > 0 on fixture duplicated session + retry; unattributed group present.
- A3 [U4] token kinds separate; measured/estimated/unpriced separate.
- A4 [U5] quota windows 5h/7d with resetAt, capturedAt; offline host and snapshot-less hosts listed.
- A5 [U6] reconcile.ok true on fixture and on live run.
- A6 [U7] no prompt/secret text in output (test).
- A7 merged to main, deployed bhd-main2 sha = origin/main, live proof posted.

## Failure modes
- F1 claude store huge → per-file event cache (rowcache keyed by fingerprint) + skip files with mtime < since.
- F2 remote host still on old oas (no `usage` cmd) → host `offline` with "unknown command" error, run continues.
- F3 dashboard snapshot schema drift → parse defensively; bad file → quota null + stderr line.
- F4 price table model-name misses → unpriced, visible, never silent zero.

## Rollback
- Revert merge commit; redeploy previous sha with `ops/deploy/oas-host.sh bhd-main2 <sha>`. New command only; existing commands untouched.

## Verification signals
- `bun test test/usage` green; full suite no new failures vs main baseline; live run reconcile.ok=true, hosts listed, quota capturedAt within 10 min.

## Signoff
- @V plan: pending
