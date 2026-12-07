PASS 8491e5876ff9ce20ad25d875c3edb757c7a94cc5

# Verifier verdict: oas index-sync (round 1, APPROVE)
Verifier: @V (single independent pass by the assigned verifier agent; no jewilo session id; no peer verifier in this step).
Target: branch idx-merge HEAD 8491e5876ff9ce20ad25d875c3edb757c7a94cc5 (already contains merged PR #57 feat/index-sync + dashboard). Base for comparison: e1a45ec (main before PR #57).

## Rules + intentions
- [U1] "make oas to have the multiple machine feat (like atuin)": multi-host list/read/sync present, v1 `--fresh` path kept; hosts-* tests green. PASS
- [U2] "just sync indexing ... small / metadata ... accept data not available in the host": replica holds metadata + snippet (<=500 chars), no bodies; `read --host main2` with host unreachable prints `session body lives on main2, not synced (host unreachable)`. PASS
- [U1-goal] implement completely, deployed, Slack post: deploy scripts (oas-hosts-config.sh, oas-sync-schedule.sh) present and tested; deploy and Slack post are lead steps, out of scope here.
- Plan G2 redaction: redactSecrets runs before the 500-char cut; covered by test/index-snippet.test.ts (green).
- Plan G1: temp-file + rename, 0600 file / 0700 dir (snippet.ts, hosts.ts writeCache). PASS
- Plan G5: cron line has PATH with bun dir, `flock -n -E 0`, log file, marker `# oas-sync`, idempotent replace. PASS (read; test/index-deploy.test.ts green)
- Project rules (AGENTS.md/CLAUDE.md): tests via bun test; no secrets printed; main4 checkout untouched by this step.

## Evidence
- Typecheck: `bun run typecheck` exit 0 on HEAD and on base e1a45ec; 0 "error TS" both. No new errors.
- Full `bun test` (pueue group oas:test): HEAD 2450 pass / 6 skip / 13 fail (2469 tests, 132 files); base 2346 pass / 6 skip / 13 fail (2365 tests, 127 files). Failing test names compared: identical sets (diff empty). NEW failures = 0. All 104 added tests pass.
- Pre-existing base failures (13, same on base): GAP 9b show-alias x2; GAP 11 project-scope x6; session-list-routing Zone 3 x1; buildForkChain circular x3; OpenCode "warns when more than 100 messages" (flaky timeout 7.2 s).
- Live probe (temp HOME, no ssh): search --text 'needle (x' (regex chars) returns the replica row, text ends `(synced 15h ago)`; list --host main2 --format json shows host, snippet, synced_at; --roots-only exits with `--roots-only needs live data, add --fresh`; replica missing gives `host main2: not synced yet, run oas sync`; `oas --help` lists `oas sync` and `--fresh`.

## Issues
- None blocking. Nit N1: header comments in src/core/index-sync.ts and src/core/snippet.ts still say "Scaffold shells: GREEN implements"; stale, harmless.
- Not verified here (lead steps): D2/D7/D9/D14/D16 live deploy on main4/main2, D11 Slack post.

Verdict: APPROVE
