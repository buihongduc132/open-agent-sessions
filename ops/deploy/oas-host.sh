#!/usr/bin/env bash
# Install or update oas on one remote machine over ssh, then verify the commit.
# Usage: oas-host.sh <ssh-host> [expected-sha]
#   expected-sha default: `git rev-parse --short origin/main` of this repo.
# Installs into ~/.oas (bin in ~/.oas/bin) on the remote. Never touches
# ~/.local/bin/oas or any existing checkout there.
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: $0 <ssh-host> [expected-sha]" >&2
  exit 2
fi

host="$1"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
expected="${2:-$(git -C "$repo_root" rev-parse --short origin/main)}"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=5)

# 1. Run the repo installer on the remote (script text goes over stdin; remote shell expands $HOME).
ssh "${ssh_opts[@]}" "$host" 'OAS_INSTALL_DIR="$HOME/.oas" OAS_BIN_DIR="$HOME/.oas/bin" bash -s # scripts/install.sh via stdin' \
  < "$repo_root/scripts/install.sh"

# 2. Resolve the remote home, build the absolute oas path, read its version line.
home="$(ssh "${ssh_opts[@]}" "$host" 'printf %s "$HOME"')"
abs_path="$home/.oas/bin/oas"
version="$(ssh "${ssh_opts[@]}" "$host" "'$abs_path' --version" | tail -n 1)"
sha="${version##* }"

echo "oas path: $abs_path"
echo "oas version: $version"

# 3. Fail when the remote commit differs from the expected one (prefix match either way).
if [ -z "$sha" ] || { [[ "$sha" != "$expected"* ]] && [[ "$expected" != "$sha"* ]]; }; then
  echo "sha mismatch: remote $sha, expected $expected" >&2
  exit 1
fi
echo "sha ok: $sha"
