#!/usr/bin/env bash
# Provision the `hosts:` list of ~/.config/oas/config.yaml with a managed block (idempotent).
# Usage: oas-hosts-config.sh [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS
#   no --ssh = this machine; with --ssh = same edit over ssh (BatchMode).
# A `hosts:` key outside the managed block wins: file stays untouched, exit 0.
set -euo pipefail

ssh_dest=""; peer=""; peer_ssh=""; peer_oas=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ssh) ssh_dest="${2:-}"; shift 2 ;;
    --peer) peer="${2:-}"; shift 2 ;;
    --peer-ssh) peer_ssh="${2:-}"; shift 2 ;;
    --peer-oas) peer_oas="${2:-}"; shift 2 ;;
    *) echo "usage: $0 [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS" >&2; exit 2 ;;
  esac
done
for pair in "peer:$peer" "peer-ssh:$peer_ssh" "peer-oas:$peer_oas"; do
  if [ -z "${pair#*:}" ]; then echo "oas-hosts-config: --${pair%%:*} is required" >&2; exit 1; fi
done

read -r -d '' body <<'BODY' || true
set -eu
peer="$1"; peer_ssh="$2"; peer_oas="$3"
umask 077
dir="$HOME/.config/oas"; f="$dir/config.yaml"
mkdir -p -m 0700 "$dir"
stripped="$(mktemp "$dir/.config.XXXXXX")"
trap 'rm -f "$stripped" "$stripped.new"' EXIT
if [ -f "$f" ]; then
  awk '/^# oas-hosts begin$/{skip=1; next} /^# oas-hosts end$/{skip=0; next} !skip{print}' "$f" > "$stripped"
else
  : > "$stripped"
fi
if grep -q '^hosts:' "$stripped"; then
  echo "hosts: already configured, left untouched"
  exit 0
fi
{
  cat "$stripped"
  [ ! -s "$stripped" ] || [ -z "$(tail -c1 "$stripped")" ] || echo
  echo "# oas-hosts begin"
  echo "hosts:"
  echo "  - name: $peer"
  echo "    ssh: $peer_ssh"
  echo "    oas: $peer_oas"
  echo "    enabled: true"
  echo "    timeout_s: 120"
  echo "# oas-hosts end"
} > "$stripped.new"
chmod 0600 "$stripped.new"
mv "$stripped.new" "$f"
chmod 0600 "$f"
echo "hosts configured: $peer"
BODY

if [ -z "$ssh_dest" ]; then
  bash -c "$body" _ "$peer" "$peer_ssh" "$peer_oas"
else
  q="$(printf '%q' "$body")"
  ssh -o BatchMode=yes -o ConnectTimeout=5 "$ssh_dest" \
    "bash -c $q _ $(printf '%q' "$peer") $(printf '%q' "$peer_ssh") $(printf '%q' "$peer_oas")"
fi
