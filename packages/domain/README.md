# @new-reminder/domain

Fastify routes, services, repositories, queues, the scheduler and the WhatsApp session. The root `src` symlink points to `src` here.

## Usage

Add `@new-reminder/domain` as a `workspace:*` dependency and import a module by its path under `src`, for example `@new-reminder/domain/infra/redis`. A folder needs its file name: `@new-reminder/domain/modules/reminder-delivery/index`.

Bundlers must keep this package external. A bundled copy would open its own Prisma client, Redis connection and WhatsApp session.

## Commands

From the root, run `bun run --cwd packages/domain lint`. It type-checks with the web app's TypeScript rules. Tests live in the root `test` folder.
