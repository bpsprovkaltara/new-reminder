#!/bin/sh
set -eu

# Every role migrates. `prisma migrate deploy` takes a database advisory lock
# (that is what PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK turns off), so parallel
# starts serialise instead of racing. Running it per role is also what makes
# each role block until the schema is current before it boots — restricting
# migration to one role would let scheduler/worker come up against a stale
# schema whenever a release adds a migration.
npx prisma migrate deploy

exec node apps/api/dist/main.js
