# Testing

This guide covers the test commands, isolated fixtures, accounts, and scenarios for new-reminder.

## Test lanes and commands

The API runs Vitest through Bun to avoid the Node shebang. Root `vitest.config.mts` defines unit and integration projects; the integration project loads the TanStack Start plugin, so tests call the routes in `apps/web/src/routes` from source; the web app uses `apps/web/vitest.config.ts` with jsdom.

| Script | Scope |
|---|---|
| `bun run test:unit` | `test/unit/**`, without PostgreSQL or Redis |
| `bun run test:integration` | `test/integration/**`, with isolated worktree PostgreSQL and Redis |
| `bun run test` | Both API projects, then web tests |
| `bun run test:coverage` | Both API projects with Istanbul, then web coverage |

Run one unit file with `bun run test:unit test/unit/<file>.test.ts`.

- Unit setup `test/support/unit-env.ts` points database and Redis URLs at closed ports so misplaced integration tests fail. Unit files run in parallel.
- Integration global setup `test/support/global-setup.ts` creates the database once and fails when `TEST_DATABASE_URL` is absent. `test/support/test-env.ts` initializes each worker. Files run sequentially because they share one database and Redis prefix; test and hook timeouts are 30 seconds.
- Put file-specific environment values in `vi.hoisted(...)` so hoisted ESM imports read the intended values.
- `Bun.password` is isolated in `packages/domain/src/adapters/auth/bun-password-hasher.ts` behind `adapters/auth/port.ts`. Auth routes, bootstrap and seed use it; `test/unit/bun-password-hasher.test.ts` covers real Bun hashing and legacy Argon2id.

## HTTP contract tests

`bun run test:integration web-accounts-sso.test.ts web-admin-sso.test.ts`
uses the web handler, an isolated database and a local Accounts stand-in
with RSA keys. It needs no live Accounts credentials. Browser verification
covers document redirects, cookie handling across origins and tab completion.

`test/integration/http-contract-*.test.ts` record the HTTP behavior that the dashboard and the integrated applications rely on: access rules per route, HEAD and unknown paths, unreadable bodies, rate limits, body coercion, and response fields. They describe the wire, not the framework.

`test/support/http-client.ts` offers the `inject()` call shape for any `Request` to `Response` handler. `buildWebApp()` in `test/integration/support/web-app.ts` returns it for the handler that the `web` role runs; `startWebApp()` adds a stand-in dashboard and a client IP with its own rate limit. A new API route needs a row in the access table of `http-contract-access.test.ts`.

`test/integration/web-route-access.test.ts` walks the Start route tree. It fails when a handler does not name exactly one rule from `access`, when a public route is not on its list, or when a path does not answer unknown methods with 404.

## Coverage

Istanbul is used because Bun lacks `node:inspector`, required by V8 coverage. API coverage includes `apps/server/src/**`, `packages/*/src/**`, and the server part of `apps/web/src` (`server/` and the API and health routes); type-only files and barrel exports have no statements. Root `vitest.config.mts` sets an 80% global floor for lines, functions, branches and statements. The web configuration has its own thresholds.

## Test database and Redis

| Resource | Name |
|---|---|
| PostgreSQL template | `new_reminder_<slug>_tmpl_test` |
| Per-run database | `new_reminder_<slug>_test` |
| Redis | `TEST_REDIS_URL`, database 1–15 (default 15) |
| Redis keys and BullMQ queues | `<slug>:` prefix, e.g. `<slug>:bull:reminder-outbound` |

- The main checkout uses slug `main`; a worktree uses the snake-cased basename. `TEST_DB_SLUG` overrides it. Database names must match `^[a-z0-9_]+_test$` before the first query.
- The template is rebuilt by `prisma migrate deploy` only when the hash of `prisma/migrations` changes; the hash is stored in the database comment. Every run recreates its database using `CREATE DATABASE ... TEMPLATE`.
- `TEST_DATABASE_URL` must refer to a local server without a database name or `?host=`. Setup sets `DATABASE_URL_TEST` and overrides `DATABASE_URL`; an explicitly supplied `DATABASE_URL_TEST` must also be local and end in `_test`.
- Test Redis must be local; DB 0 is rejected. Setup sets `REDIS_URL` and `REDIS_KEY_PREFIX`, including for placeholder-only tests. Never use `FLUSHALL` or `FLUSHDB`; remove only your own prefixed keys.
- Integration setup fails without `TEST_DATABASE_URL`; unit tests need no services. Application Redis keys and the BullMQ prefix both use `REDIS_KEY_PREFIX`; an empty production prefix retains `bull:` and `reminder:`.

```bash
cp .env.test.example .env.test   # set USER
bun run test
```

The helper reads only `TEST_*` from `.env.test`; a worktree without one uses the main checkout's file. Setup supplies a test-only `WEB_JWT_ACCESS_SECRET` if absent. CI uses PostgreSQL 16 and Redis 7 with `new_reminder_main_test` and prefix `main:`.

## Test accounts

`prisma/test-accounts.ts` is authoritative. `admin@test.local` accesses the dashboard with the non-secret test password `Test1234!`. `AdminUser` has only email and password: inactive, unassigned-unit and additional employee roles cannot be represented without schema changes.

## End-to-end tests

```bash
bunx playwright install chromium   # once per machine
bun run test:e2e
E2E_SKIP_BUILD=1 bun run test:e2e   # reuse existing apps/web/dist
```

Playwright starts the API in `web` role on a free port and waits for `/readyz`; it does not reuse an existing server. A second `web` server on the same build and database has SSO on with a fake Accounts (`e2e/sso-server.ts`); set `E2E_ACCOUNTS_URL`, `E2E_ACCOUNTS_SECRET` and `E2E_SSO_PORT` to use a real one. `e2e/setup-db.ts` recreates the worktree's `_e2e_test` database from its template and runs `prisma/seed.ts`. It builds the web app unless `E2E_SKIP_BUILD=1`. Redis uses the separate `<slug>_e2e:` prefix, a fresh `WEB_JWT_ACCESS_SECRET`, and insecure cookies only for local HTTP.

`e2e/auth.setup.ts` logs in through the UI and saves ignored storage state in `e2e/.auth/`. `e2e/role-matrix.spec.ts` checks the admin dashboard and `/users`, the public landing page, anonymous redirect to login, and wrong-password rejection. `e2e/whatsapp-multi-bot.spec.ts` runs the thin multi-bot dashboard flow (account pairing status, per-bot verification view and activation link, organizational reminder sender assignment and simulated test send, and API key bot assignment) against the built Start bundle without real WhatsApp traffic. `test/integration/whatsapp-cutover-rehearsal.test.ts` rehearses the repeatable single-account upgrade, reconciliation, restart continuity, and combined/split deployment checks. There is one dashboard role.

The `scripts/browser-slot.sh` wrapper acquires a machine browser slot (`TESTING.md` §5e), or runs directly in CI. If the slot remains occupied, it exits 75 without starting a browser. Local execution requires `with-browser-slot` on `PATH`; `PW_WORKERS` defaults to 2 and global timeout is 45 minutes. Subagents do not run this lane; the gate runs it once. Web unit tests use jsdom and there is currently no Browser Mode lane.

Chromium runs headless. Traces, screenshots and video are retained on failure under `test-results/`; the CI E2E job uploads those and `playwright-report/` on failure.

`e2e/motion-recording.spec.ts` (1280x720) and `e2e/motion-recording-mobile.spec.ts` (390x844) walk through navigation, the sidebar, a sheet, a select, a popover, a dialog, tabs and the mobile menu with pauses, and always record video. The CI E2E job uploads those videos as the `motion-recording` artifact (7 days), pass or fail. They are for reviewing motion and assert only visibility.

## Lane profile

The API has unit and integration coverage, including BullMQ jobs against isolated PostgreSQL and Redis. Browser E2E is a role smoke test plus a thin end-to-end flow; new logic and authorization tests belong in integration tests.

## Verification skill

[verify-new-reminder](../.claude/skills/verify-new-reminder/SKILL.md) and its [feature map](../.claude/skills/verify-new-reminder/features/README.md) run an isolated web role. The helper verifies login and synthetic user creation against test PostgreSQL without starting the WhatsApp worker.

## Development seed

```bash
bun run db:seed
```

The seed creates or updates `admin@test.local` with an Argon2id hash; rerunning restores its password. It rejects production, non-local hosts including `?host=` overrides, and database names other than `new_reminder`, `*_dev`, or `*_test`. Production administration uses `web:bootstrap-admin` with an explicit email and password. `test/unit/test-db.test.ts` covers DB/Redis guards and `test/unit/test-accounts.test.ts` covers seed guards.
