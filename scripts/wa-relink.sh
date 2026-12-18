#!/usr/bin/env bash
# Re-link the WhatsApp bot through a browser session import, in one command.
# Runs on the computer whose Chrome can finish the passkey (e.g. a Mac with Bluetooth);
# the bot host is reached over SSH. The capture travels inside the SSH pipe and is
# never written to disk on either side.
#
# Usage: wa-relink.sh <ssh-host> [repo-path-on-host]
#   Stop the bot (roles all/worker) on the host first; start it again afterwards.
set -euo pipefail

host=${1:?usage: wa-relink.sh <ssh-host> [repo-path-on-host]}
repo=${2:-Projects/01-active/new-reminder} # relative paths resolve from the remote home
bun='$HOME/.bun/bin/bun'                   # non-interactive SSH shells skip ~/.bashrc PATH

node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null ||
  { echo "Node.js 22 or newer is required (brew install node)." >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "1/3 Checking the bot host..." >&2
ssh -n "$host" "cd \"$repo\" && $bun run --silent wa:import-browser -- --check"

echo "2/3 Opening Chrome: scan the QR, finish the passkey, do not log out." >&2
ssh -n "$host" "cat \"$repo/scripts/wa-browser-capture.cjs\"" > "$tmp/capture.cjs"

# 3/3: the host validates, backs up, imports, and verifies (restoring on failure).
node "$tmp/capture.cjs" --stdout | ssh "$host" "cd \"$repo\" && $bun run --silent wa:import-browser -- -"

echo "Done. Start the bot on $host." >&2
