#!/bin/sh
set -eu

npx prisma migrate deploy

ROLE="${REMINDER_ROLE:-all}"

if [ "$ROLE" = "web" ] || [ "$ROLE" = "all" ]; then
  export API_INTERNAL_PORT="${API_INTERNAL_PORT:-3001}"
  export WEB_UI_PORT="${WEB_UI_PORT:-4173}"
  # Nest API on internal port
  PORT="$API_INTERNAL_PORT" HEALTH_BIND=127.0.0.1 node apps/api/dist/main.js &
  NEST_PID=$!
  # Start UI on internal port
  PORT="$WEB_UI_PORT" NITRO_PORT="$WEB_UI_PORT" HOST=127.0.0.1 node apps/web/.output/server/index.mjs &
  WEB_PID=$!
  # Public proxy on PORT (compose maps this)
  PORT="${PORT:-3000}" node /app/scripts/web-proxy.cjs &
  PROXY_PID=$!

  term() {
    kill "$NEST_PID" "$WEB_PID" "$PROXY_PID" 2>/dev/null || true
    wait || true
  }
  trap term INT TERM
  wait "$PROXY_PID"
else
  # scheduler / worker: Nest only (health + role work)
  node apps/api/dist/main.js
fi
