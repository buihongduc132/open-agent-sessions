# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Added

- `oas skills`: cmd-pallet command and skill uses by item, session, harness and machine, with least and never used items; `--since/--until/--kind/--status/--format json|text|events/--local-only`; local use ledger `~/.local/share/oas/uses.sqlite`. Each source says where its proven evidence starts (`oldest`) and, for claude, how far back typed prompts go (`typedOldest`); peers are pulled for at least 45 days and the last answer is kept. Network disks are never read: a store there is reported as not read, and the project of a session there comes from its path. New modules under `src/uses/`.
- `oas skills` cost report (`perf`, `active`): per load of a command or skill its wait, tool calls, model requests, text and price at one rate for every model; the price of the always-present list; all sessions per day, for shares. Read from claude, codex and hermes in a second pass with own tables in the use ledger. The first pass of a machine takes minutes (main4: 4-6 min): run `oas skills --local-only` there by hand once, also after a change of `PERF_RULES_VERSION`.
- Synced small index: `oas sync` pulls metadata + redacted snippet (max 500 chars) of every host into `~/.cache/oas/index/<host>.json`; `session list|search` read it with zero ssh (rows end `(synced <age> ago)`), `--fresh` keeps the live pull, `session list --with-snippet`, plain `session body lives on <host>, not synced` message, deploy installs the `hosts:` block and a `# oas-sync` cron line.
- `oas export` turn-based file export (`--dir`): `--type split_turn|consolidate` (default split_turn, one file per turn), `--prefix` (default `YYYY-MM-DD`), relative turn bounds `--from-relative/--to-relative` (pandas model: `0` = current, `-1` = previous), absolute `--from/--to`, `--with-tools/--with-thinking/--with-*` part inclusion, `--dry-run` preview (first/last 200 chars + tool stats per turn, no disk writes), `--force` collision override, atomic writes, all-or-nothing preflight, alias-scan targeting, exit codes `2` (usage/conflicts) and `3` (dir-mode runtime errors). New modules: `src/core/turns.ts` (turn engine), `src/core/export-sink.ts` (atomic file sink seam), `src/cli/export-options.ts` (flag registry), `src/cli/export-dir.ts` (orchestration). Formatter hardening: YAML-safe frontmatter, dynamic fences, injection escaping, 64KB per-part cap (csf lossless).

### Changed

- The `skills` stat of claude and pi now counts cmd and skill loads (tool calls and reads of their files), with the same detection as `oas skills`. Before, claude counted only the `Skill` tool and pi counted `SKILL.md` reads, so the numbers are not comparable across the change. The dashboard label is `Cmd / skill loads`; the stats row cache is rebuilt (`stats-2`).

### Removed

- `items[].perf`, `summary`, `sessionCount`, `turnCount` and the `load*` fields of `oas skills` (#90): the load time was the gap after a search call, 0 for nearly every item. Replaced by the cost report.
- `src/skill-usage/` (analyzer library with its fuzzy text-mention matcher and JSON cache) and `scripts/skill-usage-heatmap.ts`. Use `oas skills`.

### Fixed

- pi adapter `getSessionDetail` returns `null` on not-found (was throw) — aligns with Adapter contract; `Adapter`/registry signatures widened to `SessionDetail | null`.
- export flag parser: value-taking flags consume the next token even when it starts with `-`/`--` (real pi session ids are `--`-prefixed).

- Grok CLI adapter (`src/adapters/grok.ts`): list, time-range, search, tool search, and session detail from `~/.grok/sessions` (or `$GROK_HOME/sessions`). Parses `summary.json` + `chat_history.jsonl` including user text, assistant text, reasoning, and tool calls.

## [0.1.0] - 2026-03-02

### Added

- Initial release of open-agent-sessions
- YAML configuration loading and validation
- Adapter registry with duplicate detection
- SessionSummary normalization across adapters
- OpenCode adapter with SQLite database support
- OpenCode adapter with JSONL file support
- Basic list operations across multiple agents
- Comprehensive test suite (100+ tests passing)

### Features

- Multi-agent architecture (OpenCode implemented, Codex and Claude planned)
- Flexible storage modes (auto, db, jsonl)
- Type-safe TypeScript implementation
- Programmatic adapter API for library usage
- Test-driven development approach

### Documentation

- Complete README with usage examples
- Contributing guidelines with TDD philosophy
- Security policy and best practices
- Code of Conduct (Contributor Covenant 2.0)

[0.1.0]: https://github.com/buihongduc132/open-agent-sessions/releases/tag/v0.1.0
