# Developing new-reminder

## Prerequisites

| Tool | Version source or requirement |
|---|---|
| Bun | Root `packageManager`: 1.4.5; API and Docker runtime |
| Node.js | 22 (`.nvmrc`, engines); web tests, lint and E2E. API tests run Vitest in Bun |
| TypeScript/frameworks | `bun.lock` |
| PostgreSQL/Redis | Separate local/test services; never use production |

Check `bun --version` and `node --version`. Installation requires no GitHub token; design-system components are registry copies already in the repo. See [AGENTS](../AGENTS.md).

## Local setup

Prepare local PostgreSQL and Redis first: this repository's Compose configuration does not provide them.

```bash
bun install
cp .env.example .env
# Set DATABASE_URL, REDIS_URL, PRIMARY_ADMIN and WEB_JWT_ACCESS_SECRET
bun run prisma:migrate
bun run prisma:generate
bun run web:bootstrap-admin -- <email> '<password>'
bun run dev
```

The `all` role starts WhatsApp for initial pairing. To develop the dashboard without a bot connection, run `bun run dev:api` and `bun run dev:web` in separate terminals, or use `bun run dev:stack`.

The default development ports are API `3005` and frontend `5175`. Run `bun run dev:stack` for both. For another worktree, set distinct `API_PORT` and `WEB_PORT` in the shell before starting the stack. Vite fails if its port is occupied. These development settings do not change production ports.

Vite runs the TanStack Start routes itself, with the real domain, and reloads them when you edit a route or `packages/domain`. It does not need the server on port 3005, which runs the built bundle in `apps/web/dist`: `start:dev` builds it when it is missing, and you rebuild with `bun run build:web` after changing a route. That server also serves the built dashboard, which is the simplest way to test WhatsApp pairing with role `all`.

## Environment

`packages/domain/src/config/env.ts` is authoritative; `.env.example` is the template. All roles share the same DB and Redis. JWT uses only `WEB_JWT_ACCESS_SECRET` (at least 32 characters); refresh tokens are random, rotating and hashed. `WEB_JWT_REFRESH_SECRET` in an older Docker template is ignored by the implementation.

Review `bunfig.toml` and `package.json` before changing dependencies: `linker = "hoisted"`, `trustedDependencies` and `patchedDependencies` are active configuration. Resolved versions are in `bun.lock`.

## Scripts

| Root command | Purpose |
|---|---|
| `bun run dev` / `dev:api` / `dev:web` / `dev:stack` | All roles, web API role, Vite, or both |
| `bun run build` / `build:web` | Build the dashboard and the Start routes that the server loads |
| `bun run start` / `start:scheduler` / `start:worker` / `start:web` | Run roles from the TypeScript source |
| `bun run lint` | Run `tsc --noEmit` for the domain package and the server |
| `bun run test` / `test:unit` / `test:integration` / `test:coverage` | Vitest in Bun; `test` and `test:coverage` also run web checks |
| `bun run prisma:generate` / `prisma:migrate` | Generate the client or apply the existing schema workflow |
| `bun run users:import -- path.csv` | Import local employee CSV |
| `bun run users:sync-menara -- [--snapshot [--dry-run]]` | Sync pegawai from Menara (default incremental; snapshot once before enabling scheduler sync) |
| `bun run web:bootstrap-admin -- email password` | Bootstrap a production admin with explicit credentials |
| `bun run web:bootstrap-admin -- email --menara-id id` | Create a passwordless admin or link an unlinked admin to a synced employee ID. Preserves existing password and active status. |
| `bun run db:seed` | Seed test account `admin@test.local` / `Test1234!` in a local DB |
| `bun run wa:import-browser -- <file or -> [--check\|--dry-run]` | Import (or preflight) a WhatsApp Web session captured by `scripts/wa-relink.sh` when pairing stalls on a passkey; see [operations](operations.md#pairing-passkey-browser-import) |
| `bun run holidays:seed` | Idempotently insert national holidays and cuti bersama (SKB 3 Menteri, 2026-2027); existing dates are left untouched |
| `bun run test:e2e` | Headless Playwright dashboard smoke test; see [testing](testing.md#end-to-end-tests) |

Web supports `bun run --cwd apps/web typecheck`, `lint`, `test`, `test:coverage` and `build`. The server supports `bun run --cwd apps/server lint` and `start:dev`; the domain package supports `bun run --cwd packages/domain lint`, which applies the web TypeScript rules. Postinstall generates the Prisma client; the shared package has no separate build/test script.

## Branching and commits

The project has no separate branch or commit conventions. Preserve work in progress and get explicit approval before committing, pushing, or merging.

## Adding a feature

1. Read AGENTS, source and callers; establish the contract and tests.
2. Route data changes through schema, SQL migration, repository and facade. Do not create a second implementation under the root `src` symlink.
3. Put business logic in domain services/modules and keep routes thin: parse, call the domain, respond. An API route is a file under `apps/web/src/routes/api`; see [the HTTP layer](architecture.md#http-layer).
4. Name an `access` rule on every handler and add `ANY: notFound`. Parse the body with a Zod schema and send database rows through `filteredJson`.
5. Add query hooks/UI when needed; Vite/TanStack generates the route tree.
6. Update API/config/domain documentation and run relevant checks.

### WhatsApp commands and pagination

Command handlers live in `packages/domain/src/interfaces/whatsapp/message.controller.ts`. Add the relevant handler, service, repository, help response and tests.

Reminders use client-side slices for small catalogs (`PAGE_SIZE` 10); users use `take`/`skip` 50 and deliveries use `take`/cursor 50. Do not unify paging without accounting for volume.

## Code conventions

Use typed TypeScript, route schemas and Prisma database parameters. Do not log PII, WhatsApp bodies, credentials or pairing codes. The frontend follows [DESIGN](../DESIGN.md), design-system components and TanStack Query server state.

## Testing

Unit tests in `test/unit` need no DB or Redis; their URLs point to closed ports. Tests needing PostgreSQL or Redis belong in `test/integration`. Never run suites against production.

```bash
bun --bun vitest run --project unit test/unit/<file>.test.ts
bun run lint
bun run test:unit
bun run test:integration
bun run test
bun run test:coverage
bun run --cwd apps/web typecheck
bun run --cwd apps/web lint
bun run --cwd apps/web test
bun run --cwd apps/web test:coverage
```

Integration global setup creates `new_reminder_<slug>_test` from `TEST_DATABASE_URL`; `test/support/test-env.ts` sets `DATABASE_URL_TEST`, test Redis (DB 1–15) and a per-worktree queue prefix. Missing `TEST_DATABASE_URL` fails integration setup instead of skipping tests. The legacy `RUN_INTEGRATION_TESTS=1` mode using the development database was removed. See [testing](testing.md) for isolation and accounts.

Root `vitest.config.mts` enforces a global 80% API/shared threshold for lines, functions, branches and statements. Frontend Vitest/jsdom uses separate thresholds for files listed in `apps/web/vitest.config.ts`; API coverage includes the server part of the web app, not the dashboard.

## Debugging

- Pino JSON can be piped through pino-pretty. Filter child logger names without printing sensitive bodies.
- WhatsApp disconnected: inspect readiness, worker, session ID and the [playbook](operations.md). Re-linking can delete a particular database session only as an operator action; do not delete auth directories or volumes on rebuild.
- Backlogged queue: inspect worker, Redis, throttling, SLA and persistent status rather than blindly deleting queues.
- `packages/domain/src/config/time.ts` supports test-time simulation, for example `bun run dev -- --date 2026-05-05 --time 07:24 --day 1 --speed 60`. Accelerated ticks are for test environments only.
- Login failure: check the access secret, secure cookies/proxy, CSRF and admin bootstrap.

## Contributing

Keep diffs focused, test the contract, keep source/schema/environment/docs aligned, exclude secrets and artifacts, and run `git diff --check`. Review HMAC, SSRF, CSRF, throttling, idempotency, SLA and reconciliation where affected. Report checks not run.
