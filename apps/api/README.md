# new-reminder API

This Fastify, BullMQ, and Baileys package starts at `src/main.ts`. The domain lives in `src/domain`, which the root `src` symlink points to.

## Setup

Install dependencies and configure the app from the root using the [development guide](../../docs/development.md). Use PostgreSQL and Redis in an isolated local environment.

## Commands

From the root, run `bun run --cwd apps/api start:dev`, `bun run --cwd apps/api build`, or `bun run --cwd apps/api lint`. Lint runs `tsc --noEmit`. Set the process role with `REMINDER_ROLE`. Root scripts cover `all`, `scheduler`, `worker`, and `web`.

## References

[Root README](../../README.md), [API](../../docs/api.md), [database](../../docs/database.md), [operations](../../docs/operations.md), and [agent guide](../../AGENTS.md).
