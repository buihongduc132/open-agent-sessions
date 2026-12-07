#!/usr/bin/env bash
# Start or reload the OAS usage dashboard at HEAD (loopback :8797, tailscale serve https :18799).
# Usage: ops/deploy/oas-dash.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")/../.."
PORT=8797
TAILNET_PORT=18799
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

run() {
  if [ "$DRY" = 1 ]; then echo "dry-run: $*"; else "$@"; fi
}

SHA=$(git rev-parse --short HEAD)

listener() { ss -ltn 2>/dev/null | awk -v p=":$1" '$4 ~ (p "$") {print; exit}'; }

if [ -n "$(listener "$PORT")" ] && ! pm2 describe oas-dash >/dev/null 2>&1; then
  echo "port $PORT is in use by another process" >&2
  exit 1
fi
if [ -n "$(listener "$TAILNET_PORT")" ] && ! tailscale serve status 2>/dev/null | grep -q ":$TAILNET_PORT"; then
  echo "port $TAILNET_PORT is in use by another process" >&2
  exit 1
fi

run pm2 startOrReload ops/deploy/ecosystem.oas-dash.config.cjs --update-env
run pm2 save
run tailscale serve --bg --https="$TAILNET_PORT" "http://127.0.0.1:$PORT"

if [ "$DRY" = 1 ]; then
  echo "dry-run: poll http://127.0.0.1:$PORT/healthz for sha $SHA"
  exit 0
fi

for _ in $(seq 60); do
  if curl -fs "127.0.0.1:$PORT/healthz" | grep -q "\"$SHA\""; then
    HOST=$(tailscale status --self --json 2>/dev/null | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -1)
    echo "deployed $SHA"
    echo "url: https://${HOST:-<tailnet-host>}:$TAILNET_PORT/"
    exit 0
  fi
  sleep 1
done
pm2 logs oas-dash --lines 20 --nostream || true
echo "deploy FAILED $SHA" >&2
exit 1
