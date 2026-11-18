#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
TEST_DB_SLUG="verify_nr_$(bun -e 'process.stdout.write(crypto.randomUUID().replaceAll("-", "").slice(0,12))')"
export TEST_DB_SLUG
bun scripts/verify-isolation.ts check
cleanup() { bun scripts/verify-isolation.ts cleanup; }
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
CI= PW_WORKERS=1 scripts/browser-slot.sh bunx playwright test e2e/verify-new-reminder.spec.ts --project=chromium
