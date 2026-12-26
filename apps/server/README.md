# new-reminder server

This package holds only process wiring. `src/main.ts` reads `REMINDER_ROLE`, starts the matching parts of [`@new-reminder/domain`](../../packages/domain/README.md) and handles shutdown. Bun runs the TypeScript directly; there is no build step.

## Setup

Install dependencies and configure the app from the root using the [development guide](../../docs/development.md). Use PostgreSQL and Redis in an isolated local environment.

## Commands

From the root, run `bun run --cwd apps/server start:dev` or `bun run --cwd apps/server lint`. Lint runs `tsc --noEmit`. Root scripts cover `all`, `scheduler`, `worker`, and `web`.

## References

[Root README](../../README.md), [API](../../docs/api.md), [database](../../docs/database.md), [operations](../../docs/operations.md), and [agent guide](../../AGENTS.md).
