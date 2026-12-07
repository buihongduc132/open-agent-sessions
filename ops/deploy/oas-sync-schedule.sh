#!/usr/bin/env bash
# Install (idempotent) the user cron entry that runs `oas sync` every 10 minutes.
# Usage: oas-sync-schedule.sh [ssh-host]   (no arg = this machine)
# Env:   OAS_SYNC_OAS = absolute oas path to schedule (default: resolved on the target).
# Cron line is marked `# oas-sync`; any older line with that marker is replaced.
set -euo pipefail

if [ "$#" -gt 1 ]; then
  echo "usage: $0 [ssh-host]" >&2
  exit 2
fi
target="${1:-}"
want_oas="${OAS_SYNC_OAS:-}"

# Body runs on the target machine; $HOME and command -v resolve there.
read -r -d '' body <<'BODY' || true
set -eu
want_oas="$1"; remote="$2"
mkdir -p -m 0700 "$HOME/.cache/oas"
oas="$want_oas"
if [ -z "$oas" ]; then
  if [ "$remote" = 1 ] && [ -x "$HOME/.oas/bin/oas" ]; then oas="$HOME/.oas/bin/oas"
  else oas="$(command -v oas || true)"; fi
fi
if [ -z "$oas" ] && [ -x "$HOME/.oas/bin/oas" ]; then oas="$HOME/.oas/bin/oas"; fi
if [ -z "$oas" ]; then echo "oas-sync-schedule: oas not found" >&2; exit 1; fi
bun="$(command -v bun || true)"
if [ -z "$bun" ] && [ -x "$HOME/.bun/bin/bun" ]; then bun="$HOME/.bun/bin/bun"; fi
if [ -z "$bun" ]; then echo "oas-sync-schedule: bun not found" >&2; exit 1; fi
bundir="$(dirname "$bun")"
line="*/10 * * * * PATH=$bundir:/usr/local/bin:/usr/bin:/bin flock -n -E 0 \$HOME/.cache/oas/sync.lock $oas sync >>\$HOME/.cache/oas/sync.log 2>&1 # oas-sync"
existing="$(crontab -l 2>/dev/null | grep -v '# oas-sync' || true)"
{ [ -z "$existing" ] || printf '%s\n' "$existing"; printf '%s\n' "$line"; } | crontab -
echo "oas-sync cron installed: $line"
BODY

if [ -z "$target" ]; then
  bash -c "$body" _ "$want_oas" 0
else
  q="$(printf '%q' "$body")"
  qo="$(printf '%q' "$want_oas")"
  ssh -o BatchMode=yes -o ConnectTimeout=5 "$target" "bash -c $q _ $qo 1"
fi
