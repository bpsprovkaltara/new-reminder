# Development guide

## Prerequisites

| Tool | Minimum version | Notes |
| ------ | ---------------- | ------- |
| Node.js | 22 | Use `nvm` or `fnm` to manage versions |
| pnpm | 11 | Enabled via Corepack (`packageManager` field) |
| PostgreSQL | 16 | Local install or Docker |
| Redis | 7 | Local install or Docker |
| TypeScript | 5.8 | Installed as devDependency via pnpm |

## Local setup

```bash
# 1. Clone
git clone https://github.com/<org>/new-reminder.git
cd new-reminder

# 1b. Authenticate to GitHub Packages (one-time). pnpm does NOT expand
#     ${GITHUB_TOKEN} in the committed .npmrc, so the token must live in
#     your user-level ~/.npmrc. If you use the gh CLI token already there:
gh auth refresh -h github.com -s read:packages
#     ...or add a PAT with read:packages to ~/.npmrc:
#     //npm.pkg.github.com/:_authToken=<your-PAT>

# 2. Install dependencies
pnpm install

# 3. Copy and configure environment
cp .env.example .env
# Edit .env — set DATABASE_URL, REDIS_URL, PRIMARY_ADMIN at minimum

# 4. Start infrastructure (if using Docker for DB/Redis only)
docker compose up -d postgres redis

# 5. Apply schema and generate Prisma client
pnpm exec prisma migrate deploy
pnpm exec prisma generate

# 6. Start the monolith
pnpm dev
```

The process prints a QR code to the terminal. Scan it with WhatsApp to link the bot session. After scanning, the log shows `WhatsApp connection open`.

## Running individual roles

Run each role in a separate terminal. All share the same `.env`.

```bash
# Terminal 1 — scheduler only (enqueue jobs, no WhatsApp)
pnpm start:scheduler

# Terminal 2 — worker only (consume jobs, requires WhatsApp session)
pnpm start:worker

# Terminal 3 — web role only (REST API + SPA, no WhatsApp)
pnpm start:web
```

The web role requires `WEB_JWT_ACCESS_SECRET` and `WEB_JWT_REFRESH_SECRET` to be set. Create the first admin before starting:

```bash
pnpm web:bootstrap-admin -- admin@example.com 'Password123!'
pnpm build:dashboard   # optional, builds the SPA to dashboard/dist
pnpm start:web
```

## Simulation mode

`src/config/time.ts` supports CLI flags for time simulation. Pass them after `--`:

```bash
# Override the current time (HH:MM format)
pnpm dev -- --time 07:24

# Override the current date (YYYY-MM-DD)
pnpm dev -- --date 2026-05-02

# Override the day of week (1=Monday … 7=Sunday)
pnpm dev -- --day 1

# Speed multiplier — compress time (e.g. 60 = 1 real minute = 1 simulated hour)
pnpm dev -- --speed 60

# Combine: simulate Monday 07:24 at 60x speed
pnpm dev -- --date 2026-05-05 --time 07:24 --day 1 --speed 60
```

The `--speed N` flag divides the scheduler's `setInterval` period by N, so `60000ms / 60 = 1000ms` — one tick per second instead of per minute. Useful for testing follow-up sequences without waiting real minutes.

## Running tests

```bash
# All tests (unit + integration)
pnpm test

# Unit tests only (no DB or Redis required)
node --import tsx --test test/*.test.ts test/unit/*.test.ts

# Integration tests only (requires live DB + Redis)
pnpm test:integration

# Type-check without running tests
pnpm lint
```

### Unit tests

Located in `test/unit/`. Mock all external dependencies (Prisma, Redis, Baileys). Fast and offline. Run as part of CI on every push.

### Integration tests

Located in `test/integration/`. Require a real PostgreSQL database and Redis. Set `DATABASE_URL` and `REDIS_URL` before running. Each test file is responsible for cleaning up its own data using `after`/`afterEach` hooks. Do not use mock databases — the point is to verify actual query behavior against a real Prisma client.

## Debugging tips

### Changing log level

Set `LOG_LEVEL` in `.env`:

```env
LOG_LEVEL=debug   # verbose — shows all internal decisions
LOG_LEVEL=trace   # maximum verbosity including Baileys internals
LOG_LEVEL=warn    # quiet — only warnings and errors
```

Pino outputs structured JSON. Pipe through `pino-pretty` for readable output:

```bash
pnpm dev | pnpm dlx pino-pretty
```

### Filtering by layer

Each layer has a named child logger. Filter by the `name` field:

```bash
pnpm dev 2>&1 | grep '"name":"scheduler"'
pnpm dev 2>&1 | grep '"name":"queue"'
pnpm dev 2>&1 | grep '"name":"whatsapp"'
pnpm dev 2>&1 | grep '"name":"handler"'
```

### Re-scanning the WhatsApp QR code

If the Baileys session is invalid or expired, delete the auth directory and restart:

```bash
# Local dev
rm -rf .baileys_auth
pnpm dev
# A new QR code will be printed — scan it to re-link
```

For Docker:

```bash
docker compose stop reminder-worker
docker volume rm new-reminder_baileys_auth
docker compose start reminder-worker
docker compose logs -f reminder-worker   # wait for QR
```

If the environment uses a host bind mount for the session, clear the mounted directory instead of removing a Docker volume:

```bash
docker compose stop reminder-worker
sudo find /opt/new-reminder/baileys_auth -mindepth 1 -maxdepth 1 -exec rm -rf {} +
docker compose start reminder-worker
docker compose logs -f reminder-worker   # wait for QR
```

Do not clear `.baileys_auth`, `baileys_auth`, or `/opt/new-reminder/baileys_auth` during a normal rebuild. Those paths contain the WhatsApp linked-device session.

### Checking BullMQ queue state

Use `redis-cli` to inspect the queue directly:

```bash
redis-cli -u "$REDIS_URL"

# Count jobs by state
LLEN bull:reminder-outbound:wait
LLEN bull:reminder-outbound:active
ZCARD bull:reminder-outbound:failed
ZCARD bull:reminder-outbound:completed
```

### Checking delivery rows

```bash
psql "$DATABASE_URL"
```

```sql
-- Recent failures
SELECT phone, date, reminder_id, status, last_error, created_at
FROM reminder_deliveries
WHERE status = 'FAILED'
ORDER BY created_at DESC
LIMIT 20;

-- Today's delivery summary
SELECT status, COUNT(*)
FROM reminder_deliveries
WHERE date = CURRENT_DATE::text
GROUP BY status;
```

## Common issues and fixes

| Symptom | Likely cause | Fix |
| --------- | ------------- | ----- |
| QR code never appears | Auth dir has a valid existing session | Delete `.baileys_auth` and restart |
| Worker stays `not_ready` indefinitely | WhatsApp session expired or banned | Re-scan QR; check if account is restricted |
| Jobs stuck in `wait` state | Worker not running or paused | Start worker; verify `REDIS_URL` matches scheduler |
| `EXPIRED` deliveries increasing | Worker was down during the SLA window | Investigate worker restarts; adjust `REMINDER_SLA_MINUTES` |
| `pnpm lint` fails after `git pull` | Schema or dependency changed | Run `pnpm exec prisma generate && pnpm install` |
| Integration tests fail with connection error | DB/Redis not running | `docker compose up -d postgres redis` |
| Web role crashes on startup with JWT error | `WEB_JWT_*` secrets not set or too short | Set both to ≥32-character strings |
| Login rate limit hit during local testing | `WEB_LOGIN_RATE_MAX` default too low | Set `WEB_LOGIN_RATE_MAX=100` in `.env` for local dev |

## Adding a new WhatsApp command

1. Open `src/interfaces/whatsapp/message.controller.ts`.
2. Add a new `case` or `if` block matching the command string (e.g., `#mycommand`).
3. Implement the handler logic inline or extract it to a service in `src/services/`.
4. If new DB access is needed, add a method to the relevant repository in `src/repositories/`.
5. Update the `#help` command response to mention the new command.
6. Update the WhatsApp commands table in `README.md`.
7. Add a unit test in `test/unit/` covering the new logic.
8. Run `pnpm lint && pnpm test`.

Example skeleton:

```typescript
// Inside the command routing block in message.controller.ts
if (body === '#mycommand') {
  const result = await myService.doSomething(message.from);
  await messaging.sendMessage(message.from, { text: result });
  return;
}
```

## Dashboard pagination (client vs server)

Do not blindly unify page sizes across list pages:

| Page | Mechanism | Typical size |
| --- | --- | --- |
| Reminders / Teams | Client slice after full fetch | `PAGE_SIZE = 10` |
| Users | Server `take` / `skip` | `take = 50` |
| Deliveries | Server cursor (`take` + `cursor`) | `take = 50` |

Client-side paging is fine for small admin catalogs (reminders/teams). Server paging is required for users/deliveries because those tables grow with operations. When changing UX, keep the mechanism that matches data volume — do not force every page onto the same `take` value.

## Adding a new API endpoint

1. Open `src/web/server.ts`.
2. Register the new route using Fastify's route methods (`fastify.get`, `fastify.post`, etc.).
3. Add auth guard: call `requireAuth(request, reply)` from `src/web/auth-helpers.ts` and check scopes.
4. Add CSRF check for mutating routes: call `requireCsrf(request, reply)`.
5. If new DB access is needed, add a method to the relevant repository in `src/repositories/`.
6. Document the endpoint in `docs/api.md` with method, path, auth, request/response schema, and a curl example.
7. Run `pnpm lint`.

Example skeleton:

```typescript
// In src/web/server.ts
fastify.get('/api/v1/my-resource', async (request, reply) => {
  const actor = await requireAuth(request, reply);
  if (!actor) return; // reply already sent by requireAuth

  const data = await myRepository.findAll();
  return reply.send(data);
});
```
