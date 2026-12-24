#!/usr/bin/env bash
# Provision the `hosts:` list of ~/.config/oas/config.yaml with a managed block (idempotent).
# Usage: oas-hosts-config.sh [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS [--peer ... ]...
#   One or more peer groups (each = --peer + --peer-ssh + --peer-oas, in that order); all land in one block.
#   no --ssh = this machine; with --ssh = same edit over ssh (BatchMode).
# A `hosts:` key outside the managed block wins: file stays untouched, exit 0.
set -euo pipefail

usage() { echo "usage: $0 [--ssh DEST] --peer NAME --peer-ssh DEST --peer-oas ABS [--peer ...]..." >&2; exit 2; }
ssh_dest=""; peers=(); peer=""; peer_ssh=""; peer_oas=""
flush() {
  [ -z "$peer$peer_ssh$peer_oas" ] && return 0
  for pair in "peer:$peer" "peer-ssh:$peer_ssh" "peer-oas:$peer_oas"; do
    if [ -z "${pair#*:}" ]; then echo "oas-hosts-config: --${pair%%:*} is required" >&2; exit 1; fi
  done
  peers+=("$peer" "$peer_ssh" "$peer_oas"); peer=""; peer_ssh=""; peer_oas=""
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ssh) ssh_dest="${2:-}"; shift 2 ;;
    --peer) flush; peer="${2:-}"; shift 2 ;;
    --peer-ssh) peer_ssh="${2:-}"; shift 2 ;;
    --peer-oas) peer_oas="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done
flush
if [ "${#peers[@]}" -eq 0 ]; then echo "oas-hosts-config: --peer is required" >&2; exit 1; fi

read -r -d '' body <<'BODY' || true
set -eu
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
  while [ "$#" -ge 3 ]; do
    echo "  - name: $1"
    echo "    ssh: $2"
    echo "    oas: $3"
    echo "    enabled: true"
    shift 3
  done
  echo "# oas-hosts end"
} > "$stripped.new"
chmod 0600 "$stripped.new"
mv "$stripped.new" "$f"
chmod 0600 "$f"
echo "hosts configured: $(awk "/^  - name: /{print \$3}" "$f" | paste -sd, -)"
BODY

if [ -z "$ssh_dest" ]; then
  bash -c "$body" _ "${peers[@]}"
else
  q="$(printf '%q' "$body")"
  ssh -o BatchMode=yes -o ConnectTimeout=5 "$ssh_dest" \
    "bash -c $q _ $(printf '%q ' "${peers[@]}")"
fi
