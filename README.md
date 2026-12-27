# new-reminder — BPS attendance reminder WhatsApp bot

WhatsApp attendance reminder bot for BPS employees, with an operations dashboard.
The system sends scheduled morning and afternoon reminders, records attendance
confirmations via quick replies, exposes a REST API, and runs as a multi-role
service that can scale horizontally.

## Features

- **Scheduled reminders** morning and afternoon per employee, respecting work
  days, holidays, and leave.
- **Attendance confirmation** via WhatsApp quick replies (`1`, `2`, `3`, `4`).
- **BullMQ job queue** with per-number throttling backed by Redis.
- **Delivery audit trail**: `QUEUED → SENT / FAILED / SKIPPED / EXPIRED`.
- **Fibonacci follow-up sequence** — 5, 8, 13, 21, 34 … minutes after the first
  send.
- **REST API** and dashboard on TanStack Start; the notification routes are still moving from Fastify.
- **Reminder targets** — reminders target all active employees (`all_active`) or
  a custom participant list (`custom`).
- **Ad-hoc notification API** for other applications, with idempotency, SLA, and
  HMAC-signed webhook callbacks.
- **463 ack reconciliation** — numbers that reject messages are temporarily
  blocked; notifications already marked `SENT` are corrected to `FAILED`.
- **Health endpoints** (`/livez`, `/readyz`, `/health`) and Prometheus metrics
  (`/metrics`).
- **Four deployment roles**: monolith, scheduler only, worker only, web only.
- **Automatic national holiday sync** from a public API.
- **Bulk employee import** from CSV.

## Technology

| Package | Purpose |
|---|---|
| `fastify` ^5.12.7 | HTTP framework of the API routes not yet moved to TanStack Start |
| `@tanstack/react-start` | API routes and dashboard (file routes + Vite; the dashboard is a static SPA) |
| `@whiskeysockets/baileys` 7.0.0-rc14 | WhatsApp Web protocol (exact pin; ADR 0002) |
| `prisma` / `@prisma/client` ^6.19.0 | PostgreSQL ORM |
| `bullmq` ^5.34.5 | Redis-backed job queue |
| `ioredis` ^5.4.2 | Redis client |
| `@fastify/cookie`, `@fastify/rate-limit` | Cookies and rate limit of the routes still on Fastify |
| `jsonwebtoken` ^9.0.3 + `Bun.password` | Admin authentication |
| `pino` ^10.3.1 | Structured logging |
| `prom-client` ^15.1.3 | Prometheus metrics |
| `@sentry/node` ^10.50.0 | Error tracking (optional) |
| `typescript` ^5.8.3 | Type-checking only |

**Runtime:** Bun 1.4.5 · Bun workspaces monorepo (`workspaces` in `package.json`) · Node.js 22 for the test runner.

### Workspace layout

| Location | Package | Responsibility |
|---|---|---|
| `apps/server` | `server` | Process wiring by `REMINDER_ROLE` |
| `apps/web` | `web` | TanStack Start + React + Vite |
| `packages/domain` | `@new-reminder/domain` | Fastify routes, services, Prisma, BullMQ, Baileys |
| `packages/shared` | `@new-reminder/shared` | Shared constants |

Domain code lives under `packages/domain/src/`. The root `src` path is a
**symlink** to that directory for legacy path compatibility — do not create a
second implementation tree there and do not replace the symlink with a real
directory. Use canonical paths `packages/domain/src/...` for new files and
documentation. Process entry point is `apps/server/src/main.ts`.

### Deployment roles

`REMINDER_ROLE` is read in `packages/domain/src/config/env.ts`; `main.ts` then
decides which components are enabled:

| Role | Components |
|---|---|
| `all` | Fastify/dashboard + scheduler + Baileys + all workers |
| `scheduler` | Scheduler and HTTP health only; no Baileys connection |
| `worker` | Baileys, reminder worker, notification worker, webhook worker |
| `web` | Fastify REST + static dashboard; no scheduler and no Baileys |

All roles connect to PostgreSQL and Redis. A single WhatsApp account **must
not** be owned by more than one worker process at a time. Baileys auth state is
stored via Prisma and keyed by `BAILEYS_SESSION_ID`.

### Reminder flow

1. The scheduler checks time slots, work days, holidays, leave, active users,
   and reminder definitions.
2. The scheduler creates `ReminderDelivery` with status `QUEUED`, then enqueues
   initial and follow-up jobs on the BullMQ queue `reminder-outbound`.
3. The worker checks SLA bounds, WhatsApp status, completion/leave, and 463 ack
   suppression before sending.
4. Redis throttling spaces messages per number; the Baileys outbound gate
   controls global rate.
5. Baileys sends the message; PostgreSQL is updated to `SENT`, `FAILED`,
   `SKIPPED`, or `EXPIRED`.
6. Inbound replies are handled by the WhatsApp controller, logged, stop related
   follow-ups, and can lift reach-out blocks.

Jobs that exceed `REMINDER_SLA_MINUTES` or `NOTIFY_SLA_MINUTES` end as
`EXPIRED` — they are not sent late.

Resolved versions are sourced from `bun.lock`. Fastify 5.12.7, Prisma 6.19.3, BullMQ 5.81.5, Baileys 7.0.0-rc14, React 19.3.1 and Vite 8.3.5. Values marked `^` in the table are manifest constraints.

## Quick start

### Prerequisites

- Bun 1.4.5 (`packageManager`; pnpm/npm rejected by `preinstall`)
- Node.js 22 (`.nvmrc`) for tests
- PostgreSQL 16+
- Redis 7+

```bash
# 1. Install dependencies
bun install

# 2. Prepare environment
cp .env.example .env
```

Fill required variables in `.env`:

```env
DATABASE_URL=postgresql://user:pass@localhost:5432/reminder
REDIS_URL=redis://127.0.0.1:6379
PRIMARY_ADMIN=62812xxxxxxxx
```

```bash
# 3. Apply database schema
bunx prisma migrate deploy

# 4. Run monolith mode
bun run dev
```

Scan the QR code printed in the terminal with WhatsApp to start the session.
The bot is ready when the log shows `WhatsApp connection open`.

### Dashboard (web role)

```bash
# Create one JWT access secret; refresh tokens are random hashes
openssl rand -base64 48
```

```env
WEB_JWT_ACCESS_SECRET=<secret-access>
```

```bash
# Create the first admin account
bun run web:bootstrap-admin -- admin@example.com 'StrongPassword123!'

# Build API + dashboard
bun run build

# Dev: Fastify API (port 3005, `API_PORT`) + TanStack Start UI and routes (port 5175, `WEB_PORT`, proxies the API routes still on Fastify)
bun run dev:stack
# Open http://localhost:5175
```

### Docker Compose

PostgreSQL and Redis must already be available outside compose. Set those service URLs in `.env`; this repo’s compose runs three application roles.

```bash
cp .env.example .env
# Set DATABASE_URL, REDIS_URL, PRIMARY_ADMIN,
# WEB_JWT_ACCESS_SECRET
docker compose up -d --build
```

| Service | Host port | Notes |
|---|---|---|
| `reminder-scheduler` | 3000 | Job enqueue + health |
| `reminder-worker` | 3001 | Baileys + queue consumers |
| `reminder-web` | 3002 | Fastify REST + SPA |

Full guide — QR scan procedure, WhatsApp session storage in Postgres, and
incident handling — is in [`docs/operations.md`](docs/operations.md).

**Coolify** deploy uses one application with the Dockerfile buildpack (role
`all`) and Postgres/Redis as separate resources; see
[`docs/operations.md`](docs/operations.md#coolify-buildpack-dockerfile-satu-aplikasi).

### WhatsApp notification API

Other applications can send one-off text notifications to **registered users**
via the web-role REST API, using the same WhatsApp session as scheduled reminders
(the worker must be connected).

Create an API key in the dashboard (Settings → API keys) with scope `write`, then:

```bash
curl -sS -X POST http://localhost:3000/api/v1/notifications \
  -H "Authorization: Bearer nrk_..." \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "6281234567890",
    "message": "Pengajuan Anda telah disetujui.",
    "idempotencyKey": "app-123-approve",
    "callbackUrl": "https://your-app.example/webhooks/whatsapp"
  }'
```

Check status:

```bash
curl -sS http://localhost:3000/api/v1/notifications/<id> \
  -H "Authorization: Bearer nrk_..."
```

When delivery completes (`SENT`, `FAILED`, or `EXPIRED`), the worker POSTs JSON
to `callbackUrl` with header `X-Signature: sha256=<hmac>`, where the HMAC is
`sha256(NOTIFY_WEBHOOK_SECRET, rawBody)`. **Verify that signature on your side
before trusting the payload.**

Full integration guide for teams:
[`docs/notification-integration-guide.md`](docs/notification-integration-guide.md).

### Commands

Run from the repository root with Node 22 (see `.nvmrc`).

| Command | Purpose |
|---|---|
| `bun run dev` | Monolith (`REMINDER_ROLE=all`, watch mode) |
| `bun run dev:api` | Web-role API, watch mode |
| `bun run dev:web` | TanStack Start UI and routes (proxies the API routes still on Fastify) |
| `bun run dev:stack` | API + UI together |
| `bun run start` | Production monolith |
| `bun run start:scheduler` | Scheduler role |
| `bun run start:worker` | Worker role (Baileys + queues) |
| `bun run start:web` | Web role (REST + serve SPA build) |
| `bun run build` / `build:web` | Build the dashboard and the Start routes the server loads; the rest runs from TypeScript source |
| `bun run lint` | Type-check the domain package and the server |
| `bun run check` | Pre-PR gate: typecheck API+web, lint web, web tests, and full root tests (CI runs with Postgres/Redis) |
| `bun run test` | Node test runner for `test/`, `test/unit/`, `test/integration/` |
| `bun run test:integration` | Integration tests only |
| `bun run test:e2e` | Playwright: dashboard smoke in headless Chromium ([testing](docs/testing.md#end-to-end-tests)) |
| `bun run users:import -- <csv>` | Bulk employee import from CSV |
| `bun run users:sync-menara -- [--snapshot [--dry-run]]` | Sync pegawai from Menara (incremental by default) |
| `bun run web:bootstrap-admin -- <email> '<password>'` | Create first admin (email and password required) |
| `bun run db:seed` | Test account `admin@test.local` / `Test1234!` on local DB ([testing](docs/testing.md)) |
| `bun run prisma:generate` | Regenerate Prisma client |
| `bun run prisma:migrate` | Apply pending migrations |

The web workspace has its own commands: `bun run --cwd apps/web typecheck`,
`bun run --cwd apps/web lint`, `bun run --cwd apps/web test`, `bun run --cwd apps/web test:coverage`.

### Employee import from CSV

File format, no header row:

```text
Budi Santoso,081234567890
Siti Rahayu,6281298765432
```

```bash
bun run users:import -- employees.csv
```

Numbers starting with `08` are automatically normalized to `628`. This operation
is an upsert — existing numbers get their names updated.

### Environment variables

`.env.example` is the configuration inventory; defaults and validation live in
`packages/domain/src/config/env.ts`.

#### General

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NODE_ENV` | | `development` | `development` or `production` |
| `LOG_LEVEL` | | `info` | Pino log level |
| `SERVICE_NAME` | | `reminder` | Label in logs and metrics |
| `PORT` | | `3000` | HTTP/health server port |
| `HEALTH_BIND` | | `0.0.0.0` | Bind address |
| `HEALTH_TOKEN` | | — | Bearer token for `/health` endpoints |
| `DATABASE_URL` | **yes** | — | PostgreSQL connection |
| `REDIS_URL` | **yes** | — | Redis URL for BullMQ and throttle |
| `REMINDER_ROLE` | | `all` | `all` \| `scheduler` \| `worker` \| `web` |
| `PRIMARY_ADMIN` | **yes** | — | Admin WhatsApp number, format `62xxx` |
| `ALERT_WEBHOOK_URL` | | — | Operator webhook outside WhatsApp (`logged_out`, `reconnect_exhausted`, `pairing_wait`, `reachout_restricted`) |

#### WhatsApp / Baileys

| Variable | Default | Notes |
|---|---|---|
| `BOT_PHONE` | — | Bot’s own number, to filter self-messages |
| `BAILEYS_SESSION_ID` | `default` | Session identity for auth state in `whatsapp_auth_state`; change for multi-instance setup |
| `BAILEYS_AUTH_DIR` | `.baileys_auth` | Legacy — kept for compatibility, no longer the auth state source |
| `BAILEYS_PRINT_QR_IN_TERMINAL` | `true` | Print QR in terminal on start |
| `BAILEYS_PAIRING_CODE` | `false` | Use pairing code instead of QR when no session yet |
| `BAILEYS_PAIRING_PHONE` | — | Bot number for pairing code; falls back to `BOT_PHONE` |

#### Throttle and sending

| Variable | Default | Notes |
|---|---|---|
| `THROTTLE_PROFILE` | `default` | `default` \| `trusted` |
| `THROTTLE_MIN_MS` | `3000` | Minimum gap between messages to the same number (ms) |
| `THROTTLE_JITTER_MS` | `2000` | Additional random jitter (ms) |
| `THROTTLE_MIN_MS_TRUSTED` | `1000` | Minimum gap for trusted profile (ms) |
| `THROTTLE_JITTER_MS_TRUSTED` | `500` | Trusted profile jitter (ms) |
| `OUTBOUND_CONCURRENCY` | `2` | BullMQ worker concurrency |
| `OUTBOUND_MIN_DELAY_MS` | `250` | Minimum delay between job processing (ms) |
| `OUTBOUND_JITTER_MS` | `250` | Job processing jitter (ms) |
| `SEND_MESSAGE_MAX_RETRIES` | `3` | Maximum send attempts per message |
| `SEND_MESSAGE_RETRY_BASE_MS` | `1000` | Send retry backoff base (ms) |
| `REMINDER_SLA_MINUTES` | `15` | Job expires if not sent within this window |
| `REACHOUT_BLOCK_TTL_MS` | `86400000` | Block duration for numbers returning ack error 463; lifted automatically when that number sends an inbound message (default 24 hours) |

#### Notifications and webhooks

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NOTIFY_SLA_MINUTES` | | `15` | Notification job SLA (minutes) |
| `NOTIFY_WEBHOOK_SECRET` | **yes** if using webhooks | — | HMAC secret for `X-Signature` |
| `NOTIFY_WEBHOOK_MAX_ATTEMPTS` | | `5` | Maximum webhook delivery attempts |
| `NOTIFY_MESSAGE_MAX_LENGTH` | | `4096` | Maximum notification message length |
| `NOTIFY_DEFAULT_CALLBACK_URL` | | — | Default webhook when caller omits `callbackUrl` |
| `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS` | | `false` | Allow callbacks to private/loopback/link-local hosts. **Leave `false`** — SSRF guard; set `true` only for deliberate internal callback hosts |

#### Reporting and holidays

| Variable | Default | Notes |
|---|---|---|
| `HEALTH_REPORT_HOUR` / `HEALTH_REPORT_MINUTE` | `6` / `0` | Daily health report time via WhatsApp |
| `HOLIDAY_SYNC_ENABLED` | `false` | Enable automatic holiday sync (needs a working `HOLIDAY_API_URL`; otherwise load holidays with `bun run holidays:seed`) |
| `HOLIDAY_SYNC_HOUR` / `HOLIDAY_SYNC_MINUTE` | `3` / `0` | When to run sync |
| `HOLIDAY_API_URL` | `https://libur.deno.dev/api` | National holiday API base URL (the default host is dead; set your own when enabling sync) |
| `HOLIDAY_API_TIMEOUT_MS` | `10000` | Per-request timeout (ms) |
| `HOLIDAY_API_RETRY_MAX` | `3` | Maximum retries on 5xx/429/network failure |
| `HOLIDAY_API_RETRY_BASE_MS` | `500` | Exponential backoff base (ms) |
| `HOLIDAY_SYNC_REQUIRE_ALL_YEARS` | `true` | Commit only when all target years fetched successfully |
| `HOLIDAY_SYNC_MAX_AGE_HOURS` | `26` | Run sync on start if last success is older than this |

#### Web dashboard

| Variable | Required | Default | Notes |
|---|---|---|---|
| `WEB_JWT_ACCESS_SECRET` | **yes** (web role) | — | JWT access secret; ≥32 characters in production |
| `WEB_ACCESS_TOKEN_TTL_SECONDS` | | `900` | Access token TTL (15 minutes) |
| `WEB_REFRESH_TOKEN_TTL_SECONDS` | | `604800` | Refresh token TTL (7 days) |
| `WEB_DASHBOARD_STATIC_DIR` | | `apps/web/dist/client` | Absolute path to built SPA |
| `WEB_COOKIE_SECURE` | | follows `NODE_ENV` | Automatically `true` when NODE_ENV=production (HTTPS) |
| `WEB_TRUST_PROXY` | | `loopback,uniquelocal` | Reverse proxy addresses (IP/CIDR, comma-separated) trusted for client IP (rate limit); `true` = default, `false` when exposed directly. Hop count is not trusted: clients hitting origin directly can forge `X-Forwarded-For` |
| `WEB_LOGIN_RATE_MAX` | | `20` | Maximum login attempts per IP per window |
| `WEB_LOGIN_RATE_TIME_WINDOW_MS` | | `60000` | Login rate limit window (ms) |
| `SENTRY_DSN_WEB` | | — | Sentry DSN for web-role process |

### WhatsApp commands

#### Users

| Command | Description |
|---|---|
| `#help` | Show available commands |
| `#status` | Current attendance status |
| `#jadwal` | Your reminder schedule |
| `#nama` | Registered name |
| `#hari` | Configured work days |
| `#setwaktu` | Set custom reminder times |
| `#maxpengingat` | Set maximum follow-up count |
| `#pause` | Pause reminders temporarily |

#### Admin

| Command | Description |
|---|---|
| `#users` | List registered users |
| `#adduser` / `#removeuser` | Add or remove users |
| `#broadcast` | Send a message to all active users |
| `#setdefault` | Set default reminder times |
| `#statuspegawai` | View employee attendance status |
| `#libur` | Manage holidays |
| `#syncholiday` | Force national holiday sync |
| `#test` | Send a test message |
| `#reminderlist` | List reminder definitions |
| `#reminderadd` / `#reminderedit` | Add or edit reminder definitions |
| `#reminderon` / `#reminderoff` | Enable or disable reminders |
| `#remindertest` | Send a test reminder |

#### Quick reply codes

| Code | Meaning |
|---|---|
| `1` | Morning attendance confirmed |
| `2` | Afternoon attendance confirmed |
| `3` | Response option 3 |
| `4` | Response option 4 |

### Health endpoints

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /livez` | — | Liveness probe; returns `{status:"live",role}` |
| `GET /readyz` | — | Readiness probe: DB, Redis, WhatsApp (worker/all roles only) |
| `GET /health` | Optional `HEALTH_TOKEN` | Full detail including scheduler state |
| `GET /metrics` | — | Prometheus text-format metrics |

### Directory layout

```text
apps/
├── server/src/main.ts          # Process entry point
└── web/                        # TanStack Start + React + Vite
    └── src/routes/             # File-based routes; routeTree.gen.ts from generator
packages/
├── domain/src/                 # Domain code (root `src` is symlink here)
│   ├── config/                 # Env vars, domain constants, time helpers
│   ├── db/                     # Query facade + domain types
│   ├── infra/                  # Prisma, Redis, outbound throttle
│   ├── adapters/messaging/     # MessagingPort + Baileys implementation
│   ├── interfaces/whatsapp/    # Inbound message types + command router
│   ├── modules/                # Baileys lifecycle, cron scheduler, event emitter
│   ├── queues/                 # BullMQ queues and workers
│   ├── repositories/           # One file per Prisma model
│   ├── services/               # Eligibility, follow-up, quick replies
│   ├── web/                    # HTTP policy, auth, health, and routes still on Fastify
│   └── scripts/                # import-users.ts, bootstrap-web-admin.ts
└── shared/                     # Shared constants
prisma/schema.prisma            # Full database schema
test/                           # Unit + integration tests (Node test runner)
docs/                           # Architecture, API, deployment, runbook, ADR
```

## Deployment

Owner deploy: one Coolify application (Dockerfile buildpack, role `all`).
Self-hosted alternative: compose runs scheduler/worker/web with external
PostgreSQL and Redis. Pairing procedure, build secrets, backup, monitoring, and
rollback are in [operations](docs/operations.md).

## Contributing

In short (full conventions and Definition of Done: `AGENTS.md`):

- Apply the smallest change; do not do cleanup or refactors outside the request.
- For bugs, write a failing reproduction first when possible, then the minimum
  fix, then run focused tests.
- Access the database through Prisma and existing repositories. Schema changes
  need a new migration — do not edit applied migrations.
- PostgreSQL holds important business state; Redis is only for queues and
  coordination designed to be recoverable. Do not move important state to
  process `Map`s or timers.
- Preserve idempotency keys, BullMQ job IDs, transactions/claims, and status
  transitions that prevent duplicate sends.
- Preserve role separation: `web` code must not silently start Baileys or the
  scheduler.
- New routes follow the `/api/v1` prefix, auth hooks, schema validation, error
  format, rate limits, and audit for admin mutations.
- Align `.env.example`, API documentation, and changelog when contracts change.

### Testing

Root/API and the web workspace use different runners — do not swap their options.
`bun run test` runs Vitest on Bun for the API (`unit` and `integration`
projects), then tests `apps/web/src/**/*.test.{ts,tsx}` via Vitest/jsdom. Details
in [testing](docs/testing.md).

| Change | Minimum check |
|---|---|
| General domain/API | `bun run lint` then related tests |
| Root/API unit | `bun run test:unit` |
| Full suite | `bun run test` |
| Coverage | `bun run test:coverage` |
| Prisma/Fastify integration | `bun run test:integration` with `TEST_DATABASE_URL` ([testing](docs/testing.md)) |
| Web React/TanStack | `bun run --cwd apps/web typecheck`, `bun run --cwd apps/web lint`, `bun run --cwd apps/web test` |
| Web coverage | `bun run --cwd apps/web test:coverage` |
| Dashboard build | `bun run --cwd apps/web build` |
| Documentation only | Check links, paths, and touched commands; `git diff --check` |

Target ≥80% coverage for new or changed code. Current Vitest config enforces an
80% threshold on files listed in `apps/web/vitest.config.ts`; root config also
enforces a global 80% threshold on API and shared for four metrics. Frontend
config has separate scope and thresholds.

Do not run services, migrations, or integration tests against production data.

### License

Private — internal use by BPS Provinsi Kalimantan Utara. No public license
granted.

## Security

- Application REST lives under `/api/v1`; health and observability at `/livez`,
  `/readyz`, `/health`, `/metrics`.
- The admin dashboard uses JWT access/refresh cookies. Mutations with admin
  cookies must pass CSRF double-submit. Refresh tokens rotate and are stored as
  hashes.
- Server-to-server integration uses API keys via bearer or `X-Api-Key`,
  respecting `read`/`write` scope. API keys are not cookies; do not disable route
  auth hooks.
- Status webhooks are HMAC-SHA256 signed over the raw JSON body using
  `NOTIFY_WEBHOOK_SECRET`. Changes to body serialization or the `X-Signature`
  header are contract changes.
- Callback URLs must pass the SSRF guard **twice** — on request acceptance and
  when the worker sends. Reject userinfo, non-HTTP(S) schemes, automatic
  redirects, loopback, private/link-local/metadata IPs, and blocked DNS results.
- Global rate limits and login rate limits use Redis; inbound WhatsApp messages
  are limited per number. Do not replace them with local process state.
- Validate all input at trust boundaries. Use Prisma queries — do not concatenate
  SQL from input.
- Do not log WhatsApp message bodies, tokens, passwords, cookies, API keys,
  pairing codes, or unnecessary PII.
- Do not hardcode or commit secrets, `.env`, credentials, or sessions.

Vulnerability reports: email maintainer **izzudin609@gmail.com** — do not open
as a public issue.

## Documentation

| Document | Purpose |
|---|---|
| [PRODUCT.md](PRODUCT.md) | Users, product goals and boundaries |
| [DESIGN.md](DESIGN.md) | Dashboard visual system |
| [docs/architecture.md](docs/architecture.md) | System structure and layering |
| [docs/api.md](docs/api.md) | REST API reference |
| [docs/database.md](docs/database.md) | Schema and data access |
| [docs/operations.md](docs/operations.md) | Deployment and runbook |
| [docs/development.md](docs/development.md) | Local development |
| [docs/migrations.md](docs/migrations.md) | Migration notes |
| [docs/notification-integration-guide.md](docs/notification-integration-guide.md) | Notification API integration |
| [docs/testing.md](docs/testing.md) | Test commands and scenarios |
| [docs/adr/0001-record-architecture-decisions.md](docs/adr/0001-record-architecture-decisions.md) | Architecture decision record |
| [apps/server/README.md](apps/server/README.md) | Server process |
| [packages/domain/README.md](packages/domain/README.md) | Domain package |
| [apps/web/README.md](apps/web/README.md) | Web package |
| [packages/shared/README.md](packages/shared/README.md) | Shared package |
| [AGENTS.md](AGENTS.md) | Agent rules |

### Related projects

- [Suaraku](https://github.com/bpsprovkaltara/suaraku) — consumer of the WhatsApp notification API.
