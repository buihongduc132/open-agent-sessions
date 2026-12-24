#!/usr/bin/env bash
# Install (idempotent) or remove the user cron entry that refreshes the `oas usage` board snapshot every 30 minutes.
# Usage: oas-board-schedule.sh [--remove] [ssh-host]   (no host = this machine)
# Env:   OAS_BOARD_REPO = oas checkout on the target (default ~/.oas/open-agent-sessions)
# Cron line is marked `# oas-board`; any older line with that marker is replaced.
set -euo pipefail

mode=install
if [ "${1:-}" = "--remove" ]; then mode=remove; shift; fi
if [ "$#" -gt 1 ]; then echo "usage: $0 [--remove] [ssh-host]" >&2; exit 2; fi
target="${1:-}"
want_repo="${OAS_BOARD_REPO:-}"

read -r -d '' body <<'BODY' || true
set -eu
mode="$1"; repo="${2:-}"
existing="$(crontab -l 2>/dev/null | grep -v '# oas-board' || true)"
if [ "$mode" = remove ]; then
  printf '%s\n' "$existing" | crontab -
  echo "oas-board cron removed"; exit 0
fi
[ -n "$repo" ] || repo="$HOME/.oas/open-agent-sessions"
[ -f "$repo/scripts/usage/pull-board.ts" ] || { echo "oas-board-schedule: $repo/scripts/usage/pull-board.ts not found" >&2; exit 1; }
bun="$(command -v bun || true)"
if [ -z "$bun" ] && [ -x "$HOME/.bun/bin/bun" ]; then bun="$HOME/.bun/bin/bun"; fi
[ -n "$bun" ] || { echo "oas-board-schedule: bun not found" >&2; exit 1; }
mkdir -p -m 0700 "$HOME/.cache/oas"
line="*/30 * * * * flock -n -E 0 \$HOME/.cache/oas/board.lock $bun $repo/scripts/usage/pull-board.ts >>\$HOME/.cache/oas/board.log 2>&1 # oas-board"
{ [ -z "$existing" ] || printf '%s\n' "$existing"; printf '%s\n' "$line"; } | crontab -
echo "oas-board cron installed: $line"
BODY

if [ -z "$target" ]; then
  bash -c "$body" _ "$mode" "$want_repo"
else
  ssh -o BatchMode=yes -o ConnectTimeout=5 "$target" "bash -c $(printf '%q' "$body") _ $(printf '%q' "$mode") $(printf '%q' "$want_repo")"
fi
