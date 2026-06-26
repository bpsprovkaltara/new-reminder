# new-reminder

WhatsApp attendance reminder bot for BPS employees. Sends scheduled morning and afternoon check-in reminders, tracks confirmations via quick reply, exposes a REST API dashboard, and runs as a horizontally-scalable multi-role service.

## Features

- Scheduled outbound reminders (morning and afternoon) per employee
- Attendance confirmation via WhatsApp quick reply (`1`, `2`, `3`, `4`)
- BullMQ job queue with Redis-backed per-phone throttle
- Delivery audit trail: `QUEUED → SENT / FAILED / SKIPPED / EXPIRED`
- Fibonacci follow-up sequence: 5, 8, 13, 21, 34 … minutes after initial send
- REST API + React/Vite SPA dashboard (`REMINDER_ROLE=web`)
- Work teams (`tim kerja`): kelompokkan pegawai M:N, reminder dapat menarget `all_active`, satu tim, atau daftar nomor kustom
- Health endpoints (`/livez`, `/readyz`, `/health`) and Prometheus metrics (`/metrics`)
- Four deployment roles: monolith, scheduler-only, worker-only, web-only
- Automatic holiday sync from public API
- Bulk employee import from CSV

## Tech stack

| Package | Purpose |
| --- | --- |
| `@whiskeysockets/baileys` ^7.0.0-rc.9 | WhatsApp Web protocol |
| `@prisma/client` / `prisma` ^6.19.0 | PostgreSQL ORM |
| `bullmq` ^5.34.5 | Redis-backed job queue |
| `ioredis` ^5.4.2 | Redis client |
| `fastify` ^5.8.5 | HTTP framework (web role) |
| `jsonwebtoken` ^9.0.3 + `argon2` ^0.44.0 | Admin auth |
| `pino` ^10.3.1 | Structured logging |
| `prom-client` ^15.1.3 | Prometheus metrics |
| `@sentry/node` ^10.50.0 | Error tracking (optional) |
| `react` ^18.3.1 + `vite` ^8.0.10 | SPA dashboard + design system host |
| `typescript` ^5.8.3 + `tsx` ^4.20.3 | Runtime + compilation |

**Runtime:** Node.js 22, TypeScript 5 (CommonJS)

## Prerequisites

- Node.js 22+
- PostgreSQL 16+
- Redis 7+

## Quick start (local)

### 1. Install dependencies

```bash
npm install
```

### 2. Create environment file

```bash
cp .env.example .env
```

### 3. Set required variables in `.env`

```env
DATABASE_URL=postgresql://user:pass@localhost:5432/reminder
REDIS_URL=redis://127.0.0.1:6379
PRIMARY_ADMIN=62812xxxxxxxx
```

### 4. Apply database schema

```bash
npx prisma migrate deploy
```

### 5. Start in monolith mode

```bash
npm run dev
```

Scan the QR code printed in the terminal with WhatsApp to start the session. The bot is ready when the log shows `WhatsApp connection open`.

## Quick start (dashboard / web role)

```bash
# Generate JWT secrets (run twice for access and refresh)
openssl rand -base64 48

# Set in .env
WEB_JWT_ACCESS_SECRET=<secret-1>
WEB_JWT_REFRESH_SECRET=<secret-2>

# Create first admin account
npm run web:bootstrap-admin -- admin@example.com 'StrongPassword123!'

# Build the SPA
npm run build:dashboard

# Dashboard now uses @bpsprovkaltara/design-system (Tailwind + shadcn/ui)
# and loads Fraunces + IBM Plex fonts from Google Fonts.

# Start web role
npm run start:web
# Open http://localhost:3000
```

## Quick start (Docker Compose)

```bash
cp .env.example .env
# Edit .env — fill DATABASE_URL, REDIS_URL, PRIMARY_ADMIN, WEB_JWT_ACCESS_SECRET, WEB_JWT_REFRESH_SECRET
docker compose up -d --build
```

Services and ports:

| Service | Port (host) | Description |
| --- | --- | --- |
| `postgres` | 5432 | PostgreSQL 16 |
| `redis` | 6379 | Redis 7 (AOF) |
| `reminder-scheduler` | 3000 | Enqueue jobs + health |
| `reminder-worker` | 3001 | Baileys + queue consumer |
| `reminder-web` | 3002 | Fastify REST API + SPA |

See [`docs/deployment.md`](docs/deployment.md) for the full Docker deployment guide including QR scan procedure, persistent WhatsApp session storage, and rolling updates.

## Notification API (WhatsApp ad-hoc)

External apps can send one-off text notifications to **registered users** via the web role REST API, using the same WhatsApp session as scheduled reminders (worker must be connected).

Create an API key in the dashboard (Settings → API keys) with `write` scope, then:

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

Poll status:

```bash
curl -sS http://localhost:3000/api/v1/notifications/<id> \
  -H "Authorization: Bearer nrk_..."
```

When delivery completes (`SENT`, `FAILED`, or `EXPIRED`), the worker POSTs a JSON payload to `callbackUrl` with header `X-Signature: sha256=<hmac>` where the HMAC is `sha256(NOTIFY_WEBHOOK_SECRET, rawBody)`. Verify the signature on your side before trusting the payload.

**Pedoman lengkap untuk tim integrasi:** [`docs/notification-integration-guide.md`](docs/notification-integration-guide.md)

For **Coolify** (or any external Postgres/Redis), use [`docker-compose.coolify.yml`](docker-compose.coolify.yml) and [`docs/docker-deployment.md`](docs/docker-deployment.md#10-coolify-postgresql--redis-terpisah) § Coolify. For production Coolify deploys, mount a host directory such as `/opt/new-reminder/baileys_auth` to `/app/.baileys_auth` on `reminder-worker` so the WhatsApp session survives rebuilds and stack recreation.

## NPM scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Run monolith with `tsx` (all roles) |
| `npm run start` | Alias for monolith start |
| `npm run start:scheduler` | Scheduler role only |
| `npm run start:worker` | Worker role only (Baileys + queue consumer) |
| `npm run start:web` | Web role — Fastify REST API + SPA |
| `npm run dev:dashboard` | Vite dev server (default `http://localhost:5173`); proxies `/api`, `/livez`, `/readyz` to `http://127.0.0.1:$PORT` from repo `.env` |
| `npm run dev:dashboard:stack` | Runs `start:web` and `dev:dashboard` in one terminal; waits until `PORT` accepts TCP before starting Vite (reduces proxy `ECONNREFUSED` races) |
| `npm run build:dashboard` | Build React/Vite SPA to `dashboard/dist` |
| `npm run build` | Build dashboard then compile TypeScript to `dist/` |
| `npm run lint` | Type-check without emit (`tsc --noEmit`) |
| `npm run test` | Run all unit and integration tests |
| `npm run test:integration` | Run integration tests only (requires live DB) |
| `npm run users:import -- <csv>` | Bulk import employees from CSV |
| `npm run web:bootstrap-admin` | Create the first admin user |
| `npm run prisma:generate` | Regenerate Prisma client |
| `npm run prisma:migrate` | Apply pending migrations |

## Importing employees from CSV

File format (no header row):

```text
Budi Santoso,081234567890
Siti Rahayu,6281298765432
```

```bash
npm run users:import -- employees.csv
```

Numbers starting with `08` are automatically normalized to `628`. The operation is an upsert — existing phone numbers have their names updated.

## Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | | `development` | `development` or `production` |
| `LOG_LEVEL` | | `info` | Pino log level |
| `SERVICE_NAME` | | `reminder` | Label used in logs and metrics |
| `PORT` | | `3000` | Health/HTTP server port |
| `HEALTH_BIND` | | `0.0.0.0` | Bind address |
| `HEALTH_TOKEN` | | — | Bearer token for `/health` endpoint |
| `DATABASE_URL` | **yes** | — | PostgreSQL connection string |
| `REDIS_URL` | **yes** | — | Redis URL for BullMQ and throttle |
| `REMINDER_ROLE` | | `all` | `all` \| `scheduler` \| `worker` \| `web` |
| `PRIMARY_ADMIN` | **yes** | — | Admin WhatsApp number (`62xxx` format) |
| `BOT_PHONE` | | — | Bot's own number (optional, for self-message filter) |
| `BAILEYS_AUTH_DIR` | | `.baileys_auth` | Legacy: WhatsApp session directory (kept for backward compat; no longer used for auth persistence) |
| `BAILEYS_SESSION_ID` | | `default` | WhatsApp session identifier for DB-backed auth state (`whatsapp_auth_state` table); change for multi-instance setups |
| `BAILEYS_PRINT_QR_IN_TERMINAL` | | `true` | Print QR code in terminal on startup |
| `BAILEYS_PAIRING_CODE` | | `false` | Generate a WhatsApp pairing code instead of using QR when no session exists |
| `BAILEYS_PAIRING_PHONE` | | — | Bot phone number for pairing code; falls back to `BOT_PHONE` |
| `THROTTLE_PROFILE` | | `default` | `default` \| `trusted` |
| `THROTTLE_MIN_MS` | | `3000` | Min delay between messages to same number (ms) |
| `THROTTLE_JITTER_MS` | | `2000` | Random jitter added to throttle (ms) |
| `THROTTLE_MIN_MS_TRUSTED` | | `1000` | Min delay for trusted profile (ms) |
| `THROTTLE_JITTER_MS_TRUSTED` | | `500` | Jitter for trusted profile (ms) |
| `REMINDER_SLA_MINUTES` | | `15` | Job expires if not delivered within this window |
| `NOTIFY_SLA_MINUTES` | | `15` | Notification job SLA (minutes) |
| `NOTIFY_WEBHOOK_SECRET` | **yes** (webhooks) | — | HMAC secret for `X-Signature` on notification callbacks |
| `NOTIFY_WEBHOOK_MAX_ATTEMPTS` | | `5` | Max webhook delivery retries |
| `NOTIFY_MESSAGE_MAX_LENGTH` | | `4096` | Max notification message length (chars) |
| `NOTIFY_DEFAULT_CALLBACK_URL` | | — | Default webhook URL when caller omits `callbackUrl` |
| `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS` | | `false` | Allow webhook callbacks to private/loopback/link-local hosts. Keep `false` (SSRF guard); set `true` only for intentional internal callback hosts |
| `REACHOUT_BLOCK_TTL_MS` | | `86400000` | Durasi (ms) blokir pengiriman ke nomor yang menerima ack error 463 dari WhatsApp; dicabut otomatis saat nomor mengirim pesan masuk (default 24 jam) |
| `OUTBOUND_CONCURRENCY` | | `2` | BullMQ worker concurrency |
| `OUTBOUND_MIN_DELAY_MS` | | `250` | Min delay between job processing (ms) |
| `OUTBOUND_JITTER_MS` | | `250` | Jitter for job processing delay (ms) |
| `SEND_MESSAGE_MAX_RETRIES` | | `3` | Max send retries per message |
| `SEND_MESSAGE_RETRY_BASE_MS` | | `1000` | Base backoff for send retries (ms) |
| `HEALTH_REPORT_HOUR` | | `6` | Hour for daily WhatsApp health report |
| `HEALTH_REPORT_MINUTE` | | `0` | Minute for daily WhatsApp health report |
| `HOLIDAY_SYNC_ENABLED` | | `true` | Enable automatic holiday sync |
| `HOLIDAY_SYNC_HOUR` | | `3` | Hour to run holiday sync |
| `HOLIDAY_SYNC_MINUTE` | | `0` | Minute to run holiday sync |
| `HOLIDAY_API_URL` | | `https://libur.deno.dev/api` | National holiday API base URL |
| `HOLIDAY_API_TIMEOUT_MS` | | `10000` | Per-request timeout (ms) for holiday API |
| `HOLIDAY_API_RETRY_MAX` | | `3` | Max retry attempts on 5xx/429/network |
| `HOLIDAY_API_RETRY_BASE_MS` | | `500` | Exponential backoff base delay (ms) |
| `HOLIDAY_SYNC_REQUIRE_ALL_YEARS` | | `true` | Commit only if all target years fetched OK |
| `HOLIDAY_SYNC_MAX_AGE_HOURS` | | `26` | Run startup sync if last success older than this |
| `ALERT_WEBHOOK_URL` | | — | Webhook URL for critical WhatsApp disconnect alerts |
| `WEB_JWT_ACCESS_SECRET` | **yes** (web) | — | JWT access token secret (≥32 chars in production) |
| `WEB_JWT_REFRESH_SECRET` | **yes** (web) | — | JWT refresh token secret (≥32 chars in production) |
| `WEB_ACCESS_TOKEN_TTL_SECONDS` | | `900` | Access token TTL (15 minutes) |
| `WEB_REFRESH_TOKEN_TTL_SECONDS` | | `604800` | Refresh token TTL (7 days) |
| `WEB_DASHBOARD_STATIC_DIR` | | `dashboard/dist` | Absolute path to built SPA |
| `WEB_COOKIE_SECURE` | | `false` | Set `true` in production (HTTPS) |
| `WEB_TRUST_PROXY` | | `false` | Set `true` behind a reverse proxy |
| `WEB_LOGIN_RATE_MAX` | | `20` | Max login attempts per IP per window |
| `WEB_LOGIN_RATE_TIME_WINDOW_MS` | | `60000` | Rate limit window for login (ms) |
| `SENTRY_DSN_WEB` | | — | Sentry DSN for the web role process |

## WhatsApp commands

### User commands

| Command | Description |
| --- | --- |
| `#help` | Show available commands |
| `#status` | Show current attendance status |
| `#jadwal` | Show your reminder schedule |
| `#nama` | Show your registered name |
| `#hari` | Show your configured work days |
| `#setwaktu` | Set custom reminder times |
| `#maxpengingat` | Set max follow-up count |
| `#pause` | Pause reminders temporarily |

### Admin commands

| Command | Description |
| --- | --- |
| `#users` | List registered users |
| `#adduser` | Add a new user |
| `#removeuser` | Remove a user |
| `#broadcast` | Send message to all active users |
| `#setdefault` | Set default reminder times |
| `#statuspegawai` | View employee attendance status |
| `#libur` | Manage holidays |
| `#syncholiday` | Force sync national holidays from libur.deno.dev |
| `#test` | Send a test message |
| `#reminderlist` | List reminder definitions |
| `#reminderadd` | Add a reminder definition |
| `#reminderedit` | Edit a reminder definition |
| `#reminderon` | Enable a reminder |
| `#reminderoff` | Disable a reminder |
| `#remindertest` | Send a test reminder |

### Quick reply codes

| Code | Meaning |
| --- | --- |
| `1` | Morning attendance confirmed |
| `2` | Afternoon attendance confirmed |
| `3` | Response option 3 |
| `4` | Response option 4 |

## Health endpoints

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /livez` | None | Liveness probe — returns `{status:"live",role}` |
| `GET /readyz` | None | Readiness probe — checks DB, Redis, WhatsApp (worker/all only) |
| `GET /health` | Optional `HEALTH_TOKEN` | Full detail including scheduler state |
| `GET /metrics` | None | Prometheus text format metrics |

## Folder structure

```
src/
├── index.ts                    Bootstrap + health server + lifecycle
├── config/                     env vars, domain constants, time helpers
├── db/                         query facade + domain types
├── infra/                      Prisma, Redis, outbound throttle
├── adapters/messaging/         MessagingPort interface + Baileys implementation
├── interfaces/whatsapp/        IncomingMessage type + command router
├── modules/                    Baileys lifecycle, scheduler cron, event emitter
├── queues/                     BullMQ queue + worker (reminder-outbound)
├── repositories/               One file per Prisma model (16 repos)
├── services/                   Eligibility, follow-up, quick-reply
├── web/                        Fastify server + auth helpers (web role)
└── scripts/                    import-users.ts, bootstrap-web-admin.ts
prisma/
└── schema.prisma               Full schema (18 models)
dashboard/                      React/Vite SPA source
docs/                           Architecture, API, deployment, runbook, ADRs
test/                           Unit + integration tests
```

## Further reading

- [Architecture](docs/architecture.md)
- [API reference](docs/api.md)
- [Pedoman integrasi notifikasi WhatsApp (aplikasi lain)](docs/notification-integration-guide.md)
- [Database schema](docs/database.md)
- [Deployment guide](docs/deployment.md)
- [Development guide](docs/development.md)
- [Runbook](docs/runbook.md)
- [Docker deployment](docs/docker-deployment.md)
- [Data migration notes](docs/data-migration.md)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)
