#!/usr/bin/env bash
# Re-link the WhatsApp bot through a browser session import, in one command.
# Runs on the computer whose Chrome can finish the passkey (e.g. a Mac with Bluetooth);
# the bot host is reached over SSH. The capture travels inside the SSH pipe and is
# never written to disk on either side.
#
# Usage: wa-relink.sh <ssh-host> [repo-path-on-host]
#   Host checkout:  stop the bot (roles all/worker) on the host first; start it again afterwards.
#
#        WA_DOCKER_APP=<coolify-app-uuid> wa-relink.sh <ssh-host>
#   Docker/Coolify: the script stops the app's container itself (Coolify deletes a container it
#   stops, which would lose its env). Start the application from Coolify afterwards. The import
#   runs in a throwaway container from the app's own image, network and env (nothing is
#   exec'd into the production container, and no secret is written to disk).
set -euo pipefail

host=${1:?usage: wa-relink.sh <ssh-host> [repo-path-on-host]}
repo=${2:-Projects/01-active/new-reminder} # relative paths resolve from the remote home
app=${WA_DOCKER_APP:-}
bun='$HOME/.bun/bin/bun'                   # non-interactive SSH shells skip ~/.bashrc PATH

node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null ||
  { echo "Node.js 22 or newer is required (brew install node)." >&2; exit 1; }

# Docker mode: run a command in a one-off container cloned from the app's newest container
# (which may be stopped). stdin passes through to the container.
run_docker() { # <ssh-opts> <entrypoint> <args...>
  local opts=$1 entry=$2; shift 2
  local script='set -euo pipefail
app=$1; entry=$2; shift 2
c=$(docker ps -aq -f "name=$app" -n 1)
[ -n "$c" ] || { echo "No container found for app $app" >&2; exit 1; }
net=$(docker inspect -f "{{range \$k,\$v := .NetworkSettings.Networks}}{{\$k}}{{end}}" "$c")
exec docker run --rm -i --network "$net" \
  --env-file <(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" "$c") \
  --entrypoint "$entry" "$(docker inspect -f "{{.Config.Image}}" "$c")" "$@"'
  local cmd="bash -c $(printf %q "$script") _ $(printf %q "$app") $(printf %q "$entry")" a
  for a in "$@"; do cmd+=" $(printf %q "$a")"; done
  # shellcheck disable=SC2086
  ssh $opts "$host" "$cmd"
}

# Images built before the domain package hold compiled code instead of TypeScript.
# Drop the fallback once no rollback target is that old.
import_in_image() { # <ssh-opts> <arg>
  run_docker "$1" sh -c 'f=packages/domain/src/scripts/wa-import-browser.ts
[ -f "$f" ] || f=apps/api/dist/domain/scripts/wa-import-browser.js
exec bun "$f" "$1"' _ "$2"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "1/3 Checking the bot host..." >&2
if [ -n "$app" ]; then
  read -r -p "This stops the running $app container (bot and dashboard go down). Continue? [y/N] " ok
  [ "$ok" = y ] || { echo "Aborted." >&2; exit 1; }
  # --restart=no keeps Coolify's restart policy from bringing it back; the stopped container
  # stays, so its env remains readable for the throwaway import container.
  # shellcheck disable=SC2029
  ssh -n "$host" "c=\$(docker ps -qf name=$app -n 1) && [ -n \"\$c\" ] && docker update --restart=no \"\$c\" >/dev/null && docker stop \"\$c\" >/dev/null || [ -z \"\$(docker ps -qf name=$app)\" ]"
  # The owner key expires 30 s after the app stops; wait for it instead of failing.
  for i in 1 2 3 4 5 6 7 8; do
    import_in_image -n --check && break
    [ "$i" = 8 ] && { echo "The session is still held; is the Coolify app stopped?" >&2; exit 1; }
    sleep 8
  done
else
  ssh -n "$host" "cd \"$repo\" && $bun run --silent wa:import-browser -- --check"
fi

echo "2/3 Opening Chrome: scan the QR, finish the passkey, do not log out." >&2
local_capture="$(dirname "$0")/wa-browser-capture.cjs"
if [ -n "$app" ] && [ -f "$local_capture" ]; then
  # Run from a clone: use its capture script, so a capture fix needs no image rebuild.
  cp "$local_capture" "$tmp/capture.cjs"
elif [ -n "$app" ]; then
  run_docker -n cat scripts/wa-browser-capture.cjs > "$tmp/capture.cjs"
else
  ssh -n "$host" "cat \"$repo/scripts/wa-browser-capture.cjs\"" > "$tmp/capture.cjs"
fi

# 3/3: the host validates, backs up, imports, and verifies (restoring on failure).
if [ -n "$app" ]; then
  node "$tmp/capture.cjs" --stdout | import_in_image "" -
else
  node "$tmp/capture.cjs" --stdout | ssh "$host" "cd \"$repo\" && $bun run --silent wa:import-browser -- -"
fi

echo "Done. Start the bot on $host (in Coolify: start the application)." >&2
