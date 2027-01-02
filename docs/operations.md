# new-reminder operations

## Environment

| Environment | Infrastructure | Notes |
| --- | --- | --- |
| Local | One machine, `bun run dev` (`all` role) | Use `.env`. Baileys shows the QR code in the terminal |
| Coolify | One Dockerfile application in the `all` role, with separate PostgreSQL and Redis resources | See [Coolify](#coolify-buildpack-dockerfile-satu-aplikasi) |
| Self-hosted | `docker-compose.yml` on a VPS, with three separate roles | Terminate TLS at the reverse proxy and set `WEB_COOKIE_SECURE=true` |

`docker-compose.yml` defines three app services. `reminder-scheduler` (host port 3000), `reminder-worker` (host port 3001), and `reminder-web` (host port 3002) each listen on container port 3000. Provision PostgreSQL and Redis separately and make them reachable from the external Docker network `storage_internal`. Existing installations using the legacy storage stack can reuse that network.

Set the production URL, deployment branch, and operator contact for your installation.

## Environment variables

`DATABASE_URL` and `REDIS_URL` point to external services. `PRIMARY_ADMIN` sets the WhatsApp admin. The dashboard requires `WEB_JWT_ACCESS_SECRET` with at least 32 characters. Refresh tokens are random and stored as hashes. `NOTIFY_WEBHOOK_SECRET` signs the raw callback body and is required for callbacks. Generate secrets using `openssl rand -base64 48` and keep them in the operator's environment, outside the repository and logs.

<a id="variabel-per-role"></a>
### Variables by role

Set `DATABASE_URL`, `REDIS_URL`, `NODE_ENV=production`, and `LOG_LEVEL=info` for all roles. Compose sets `REMINDER_ROLE` per service. Leave it out of the shared `.env`.

| Role | Role-specific variables |
| --- | --- |
| `scheduler` | `PRIMARY_ADMIN`, `HEALTH_REPORT_HOUR`/`HEALTH_REPORT_MINUTE`, `HOLIDAY_SYNC_ENABLED` (default `false`), `REMINDER_SLA_MINUTES`, `MENARA_BASE_URL`/`MENARA_API_KEY`/`MENARA_SYNC_INTERVAL_MINUTES` (optional) |
| `worker` | `PRIMARY_ADMIN`, `BAILEYS_SESSION_ID` (multiple instances), `BAILEYS_PRINT_QR_IN_TERMINAL=true` (first run), `THROTTLE_PROFILE`/`THROTTLE_MIN_MS`/`THROTTLE_JITTER_MS`, `OUTBOUND_CONCURRENCY`, `ALERT_WEBHOOK_URL` (optional) |
| `web` | `WEB_JWT_ACCESS_SECRET` (≥32 characters), `WEB_COOKIE_SECURE=true`, `WEB_TRUST_PROXY` (proxy IP or CIDR, default `loopback,uniquelocal`), `WEB_LOGIN_RATE_MAX` (5–10 recommended in production), `ACCOUNTS_ALLOW_PASSWORD_LOGIN` (default `true`; `emergency_only` rejects password login for admins linked to Menara; any other value stops the start), `SENTRY_DSN_WEB` (optional) |

`BAILEYS_AUTH_DIR` remains for legacy compatibility. PostgreSQL holds the active session state.

Use `.env.example` as the template and `packages/domain/src/config/env.ts` as the source of truth. The older Docker template includes the unused `WEB_JWT_REFRESH_SECRET`. Configure `WEB_COOKIE_SECURE` and `WEB_TRUST_PROXY` for your HTTPS and reverse proxy setup. Only permit private IP callbacks with explicit operator approval.

## Enable Accounts for dashboard admins

1. Link eligible admins with `bun run web:bootstrap-admin -- <email> --menara-id <id>`.
   Keep a tested local admin. Only active admins linked to an undeleted
   employee with status `AKTIF` or `CUTI` can sign in through Accounts.
2. Register client `new-reminder` with callback
   `<WEB_PUBLIC_URL>/api/v1/auth/sso/callback` and logout return address
   `<WEB_PUBLIC_URL>/login`. Accounts then also allows that page
   with `?logged_out=1`, which the app sends on logout.
3. Set `WEB_PUBLIC_URL` to the public dashboard origin and `ACCOUNTS_URL` to
   the Accounts origin, both without paths. Use HTTPS with `WEB_COOKIE_SECURE=true`.
   HTTP is accepted only on loopback for local tests. Supply `ACCOUNTS_CLIENT_ID`
   and `ACCOUNTS_CLIENT_SECRET` on the web server. Keep query strings and
   redirect headers out of logs because they can contain codes or logout hints.
4. Set `ACCOUNTS_SSO_ENABLED=true` (default off) and restart the web role.
   Stop old web instances before cutover. The first enabled boot revokes
   existing admin sessions. Preserve the `sso_cutover` audit record so that
   later restarts leave new sessions intact. API keys stay valid.

To disable Accounts (rollback), set `ACCOUNTS_SSO_ENABLED=false` and restart
the web role. Existing SSO sessions retain their original 12-hour limit, and
local password access still follows `ACCOUNTS_ALLOW_PASSWORD_LOGIN`.

While `ACCOUNTS_SSO_ENABLED=true`, `/login?local=1` (*Akses admin darurat*)
opens the local email and password form without starting a silent check. Every
successful local password login while SSO is enabled records
`emergency_local_login` in `admin_audit_logs`.

Disabling SSO does **not** give a password to accounts that were created
automatically or to SSO-only admins created with `--menara-id` (their
`password_hash` is `NULL`). Prepare password access before rollback:

- Verify at least one local break-glass admin without a Menara link can sign
  in, or create a new local admin before rollback:
  ```bash
  bun run web:bootstrap-admin -- <email> '<password>'
  ```
  (or pass `WEB_BOOTSTRAP_EMAIL` and `WEB_BOOTSTRAP_PASSWORD` to
  `bun run web:bootstrap-admin`).
- `web:bootstrap-admin` refuses to overwrite an existing admin email. If an
  existing passwordless SSO-only admin must sign in locally after rollback,
  either create a new break-glass admin email as above or set its Argon2id
  `password_hash` in `admin_users` before disabling SSO (generate the hash with
  `NEW_PASSWORD='<password>' bun -e "console.log(await Bun.password.hash(process.env.NEW_PASSWORD!, { algorithm: 'argon2id' }))"`
  and update that row in PostgreSQL). Admins linked to Menara can use a
  password only while `ACCOUNTS_ALLOW_PASSWORD_LOGIN=true`; set it too when
  production runs `emergency_only`.

## Build and image

The Dockerfile installs from the frozen lockfile and builds the web app: the dashboard and the Start routes. Bun runs the server and domain TypeScript directly. Installation needs no token because the design system's registry components are checked in. The runtime includes the `apps/server`, `packages/domain` and `packages/shared` source and `apps/web/dist` (the dashboard and the Start routes). Leave `WEB_DASHBOARD_STATIC_DIR` empty in deployments: a path missing from the image disables the dashboard while `/readyz` stays healthy. The entrypoint sets up the Prisma client and applies migrations.

Compose runs the scheduler, worker, and web services. Provision PostgreSQL and Redis separately.

## Deploy procedure

```mermaid
flowchart LR
  DB[Provision PostgreSQL and Redis] --> Env[Configure the environment and secrets]
  Env --> Backup[Back up state]
  Backup --> Build[Build image]
  Build --> Deploy[Deploy web, scheduler, and worker]
  Deploy --> Health[Check readiness and pairing]
```

<a id="prasyarat-server"></a>
### Server prerequisites

- Docker Engine 24+ and Docker Compose v2.
- At least 1 GB of available RAM.
- Access to host ports 3000, 3001, and 3002, optionally through a reverse proxy.
- Running PostgreSQL and Redis services reachable from the containers, such as a separate storage stack or Coolify resources.

<a id="langkah"></a>
### Steps

```bash
# 1. Clone the repository
git clone https://github.com/<org>/new-reminder.git
cd new-reminder

# 2. Prepare the environment
cp .env.docker.example .env
```

Set the following values in `.env`.

```env
NODE_ENV=production
DATABASE_URL=postgresql://reminder:strongpassword@<host-postgres>:5432/reminder
REDIS_URL=redis://:<password>@<host-redis>:6379
PRIMARY_ADMIN=62812xxxxxxxx
WEB_JWT_ACCESS_SECRET=<output of: openssl rand -base64 48>
WEB_COOKIE_SECURE=true
WEB_TRUST_PROXY=true
HEALTH_TOKEN=<output of: openssl rand -hex 32>
```

```bash
# 3. Build the image and start all services
docker compose up -d --build

# 4. Verify that all containers are running
docker compose ps

# 5. Follow startup logs for the QR code on the first run
docker compose logs -f reminder-worker
```

`scripts/docker-entrypoint.sh` runs `bun node_modules/prisma/build/index.js migrate deploy` before boot in every role. Prisma's advisory lock serializes migrations during parallel starts. Confirm deployment with the following command.

```bash
docker compose exec reminder-worker bunx prisma migrate deploy
```

Create the first web admin.

```bash
docker compose exec reminder-web \
  bun packages/domain/src/scripts/bootstrap-web-admin.ts admin@example.com 'StrongPassword123!'
```

<a id="coolify-buildpack-dockerfile-satu-aplikasi"></a>
### Coolify (single application using the Dockerfile build pack)

The existing deployment uses one Coolify application with the Dockerfile build pack and the default `REMINDER_ROLE=all`. One process runs the dashboard, scheduler, and Baileys. A single WhatsApp number needs one worker and one scheduler, so separating roles adds no capacity. PostgreSQL and Redis are separate Coolify resources within the same project.

Coolify deploys and restarts this application as a rolling update, so the old and new containers run side by side for a short time. Only the process holding the Redis session lock (`whatsapp:owner:<session>`) opens a WhatsApp socket: the new container serves the dashboard at once and connects WhatsApp after the old one releases the lock on shutdown, or at most 30 seconds after it dies.

<a id="resource-di-coolify"></a>
#### Coolify resources

1. Create built-in **PostgreSQL** and **Redis** resources in the same project.
2. Create an application from this repository's `main` branch using **Build Pack: Dockerfile**, port `3000`, and one replica. Point the public domain to this application.

#### Environment

- Set `DATABASE_URL` and `REDIS_URL` to the internal connection strings from the Coolify dashboard.
- `REMINDER_ROLE` defaults to `all`.
- Set `WEB_TRUST_PROXY=true` behind the Coolify proxy and use `WEB_COOKIE_SECURE=true`.
- Set `WORKER_HEALTH_URL=http://127.0.0.1:3000`. In the `all` role, the worker runs in the same process.
- See `.env.example` for other variables such as `PRIMARY_ADMIN`, `WEB_JWT_ACCESS_SECRET`, and `HEALTH_TOKEN`.

<a id="health-migrasi-dan-admin-web"></a>
#### Health, migrations, and web admin

- Coolify uses the Dockerfile's `HEALTHCHECK`, which probes PostgreSQL and Redis through `/readyz`.
- The entrypoint runs `prisma migrate deploy` before the application starts.
- Create the first web admin from the Coolify container terminal.

```bash
bun packages/domain/src/scripts/bootstrap-web-admin.ts admin@example.com 'StrongPassword123!'
```

#### Menara pegawai sync

The scheduler syncs employees from Menara (`/api/sync/v1/pegawai/{snapshot,changes}`, the contract Kinara uses) every `MENARA_SYNC_INTERVAL_MINUTES` (default 10), plus one full snapshot a day and after each scheduler restart, when `MENARA_BASE_URL` and `MENARA_API_KEY` (scope `pegawai:read`) are set. Run the snapshot once before that; incremental sync refuses to start without its cursor (`settings.menara_sync_cursor`).

```bash
bun run users:sync-menara -- --snapshot --dry-run   # report only, rolled back
bun run users:sync-menara -- --snapshot             # apply and store cursor
```

- Every pegawai is stored in `menara_pegawai` (NIP, name, unit, position, status, raw `nomorHp`), phone or not. Menara is the only place to enter or change phone numbers; a `users` row is created or linked once Menara has a valid `nomorHp`.
- Users are matched by `menara_pegawai_id`, then adopted by normalized `nomorHp`. Role and reminder settings are never changed; the name follows Menara.
- Only `AKTIF` pegawai with a valid phone are active. Other statuses, tombstones and pegawai missing from a snapshot set `is_active=false`. A user is turned on again only if the sync turned it off (`deactivated_by_menara`), so a user an admin turned off in the dashboard stays off. This also holds when they get a new number. A linked user without a valid phone in Menara cannot be kept on by hand; the next snapshot turns them off.
- Pegawai without a valid phone (`missingPhone`) stay roster-only. A phone already linked to another pegawai (`phoneConflict`) is skipped and surfaced in the Web Admin **Users → Anomali Menara** tab (`GET /api/v1/users/menara-anomalies`).
- Newly synced Menara employees start as `Cold contacts` (`contact_trust = 'cold'`); scheduled organizational reminders and `#broadcast` blasts skip them until they send an inbound WhatsApp message (which atomically promotes them to `Verified contact`, clears any ack-463 reach-out block, and replies with the official bot `vCard`) or respond to a manual per-user activation invite (`POST /api/v1/users/:phone/activation-invite`).
- `Verified contacts` can create employee-owned `Personal reminders` via WhatsApp (`#ingatkan` interactive wizard or single-line shortcut, `#ingatanku`, `#hapus`), governed by Live Operational Settings under **Personal & Trust** (`personalReminders.enabled`, `personalReminders.maxActivePerUser` default 5, `personalReminders.maxFollowups` default 2, `personalReminders.unansweredAutoPauseThreshold` default 3). Consecutive unanswered occurrences automatically pause the personal reminder and enqueue a one-time notice; employees re-enable via `#ingatanku aktif <no>` or `#aktif`. Recurring personal reminders respect `#cuti` Mute windows, while explicit `once` personal reminders still fire during a mute.
- When Menara sync is configured and `externalSync.menaraAuthorityEnabled` is true (default), unknown WhatsApp senders do not auto-register; they receive a rate-limited polite reply directing them to register or update their number in Menara. Menara-linked users lock `name` and `phone` locally and reject hard-deletion in favor of `isActive: false`.
- When a phone number changes, everything personal moves to the new number: personal reminders, reminder participation, current leave, reminder times and working days. The old number's row is unlinked, switched off and reset, so its next owner inherits nothing. Delivery and attendance history stays on the old number. The bot role `admin` and `verified` trust do not move, so a typing mistake in Menara cannot give them to a stranger: an admin sets the role again, and the person writes to the bot once. If the number is `PRIMARY_ADMIN`, change that variable too.
- A number is free for its next owner once Menara no longer lists it for the previous one (changed, emptied or deleted). If the previous owner has no usable number yet, their data waits on an inactive user `no-number:<menara id>`, which disappears when they get one. For someone who has left, that user stays in the lists and counts, switched off. While Menara lists a number for two pegawai it stays a `phoneConflict`; someone who moved to such a number is off until Menara is corrected. Every sync run retries all waiting pegawai, so a swap is solved without help.
- Users without `menara_pegawai_id` (dashboard, CSV, WhatsApp) are never touched.
- The daily snapshot also gets past an event the sync cannot read (`CONTRACT_ERROR`, logged). After any other failure, such as a cursor Menara rejects because it was restored from a backup, the scheduler takes no snapshot; check Menara first, then run one by hand.
- A field absent from the payload keeps the stored value; `null` clears it. An empty snapshot stops with `EMPTY_SNAPSHOT` and changes nothing.
- The scheduler, on-demand lookups and the dashboard button may overlap: writes take turns on a PostgreSQL advisory lock, and a page fetched from an outdated cursor is dropped.

#### Volume & backup

- PostgreSQL backups include WhatsApp sessions in `whatsapp_auth_state`. No application volume is needed to retain them.
- Use Coolify's resource backup feature for PostgreSQL and Redis. Holidays, settings, and audit logs are also stored in PostgreSQL.

Separate roles when deployment needs differ, such as when the public dashboard must scale independently. See `docker-compose.yml` for a three-role example.

<a id="reverse-proxy-nginx-untuk-role-web"></a>
### nginx reverse proxy for the web role

Save the configuration as `/etc/nginx/sites-available/reminder-web`.

```nginx
server {
    listen 80;
    server_name dashboard.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name dashboard.example.com;

    ssl_certificate     /etc/letsencrypt/live/dashboard.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/dashboard.example.com/privkey.pem;

    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;

    location / {
        proxy_pass         http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_set_header   X-Forwarded-Host  $host;
    }
}
```

```bash
ln -s /etc/nginx/sites-available/reminder-web /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

In the web role's `.env`, set `WEB_COOKIE_SECURE=true` and `WEB_TRUST_PROXY=true` for the proxy on a private network. Include the CDN's CIDR when applicable.

### Rolling update

```bash
# 1. Pull the latest code
git pull --ff-only

# 2. Build without stopping the running containers
docker compose build

# 3. Restart in order: stateless web, scheduler, then worker
docker compose up -d --no-deps reminder-web
docker compose up -d --no-deps reminder-scheduler
docker compose up -d --no-deps reminder-worker

# 4. Confirm migrations after each role's entrypoint has run
docker compose exec reminder-worker bunx prisma migrate deploy

# 5. Check health as described in the next section
```

Wait for the worker's `/readyz` to pass, then verify the WhatsApp connection in the dashboard or worker logs.

## Scheduled tasks

### Scheduler leader lock

Each scheduler tick acquires or renews the Redis lock `reminder:scheduler:leader:*`. The lock expires after 90 seconds and is released on shutdown. This guard was added on 2026-08-22 and keeps a second scheduler replica idle to prevent duplicate dispatch. If a running scheduler appears idle, check the leader lock.

1. Run `redis-cli GET reminder:scheduler:leader:default` to find the owner's process ID and `PTTL` to check the remaining TTL.
2. Wait up to 90 seconds for a dead process's lock to expire before restarting manually.
3. Remove a lock manually only after confirming that no other scheduler is running.

<a id="maintenance-bulanan"></a>
### Monthly maintenance

Perform these checks monthly and before large deployments or schema changes.

- Check the size of `reminder_deliveries`. Archive rows older than 90 days if the table grows too large.
- Review `admin_audit_logs` for unusual admin or API key activity.
- Rotate `WEB_JWT_ACCESS_SECRET` in `.env` and restart the web role. This invalidates active admin sessions.
- Rotate `HEALTH_TOKEN` in `.env` and update the monitoring scrape configuration.
- Revoke unused API keys using `POST /api/v1/api-keys/:id/revoke`.
- Verify upcoming holidays.
  ```sql
  SELECT date, name FROM holidays
  WHERE date >= CURRENT_DATE
  ORDER BY date
  LIMIT 10;
  ```
- Holiday playbook. Automatic sync is off by default because the old API host (`libur.deno.dev`) no longer resolves; an empty `holidays` table means reminders go out on national holidays.
  - Load the yearly SKB 3 Menteri data with `bun run holidays:seed` (sources and years in `packages/domain/src/data/holiday-seed.ts`; currently 2026 and 2027). It is idempotent and only inserts missing dates, so admin edits on the "Hari Libur" page are never overwritten. Run it once per deployment database and again after the data file gains a new year.
  - Each year after the SKB is published (usually September), add the new block to the data file in a PR, deploy, and re-run the seed.
  - Cuti bersama rows are stored with `is_national = false` and a "Cuti Bersama" name prefix, so a sync never deletes them.
  - To use HTTP sync again, set `HOLIDAY_SYNC_ENABLED=true` and a working `HOLIDAY_API_URL` (or update `externalSync.holidaySyncEnabled` and `externalSync.holidayApiUrl` live in **Settings → External Sync**; URLs are SSRF-validated on save). Readiness and health do not depend on sync state, so a disabled sync is not a failure; `HOLIDAY_SYNC_MAX_AGE_HOURS` and `HOLIDAY_SYNC_REQUIRE_ALL_YEARS` apply only when sync is enabled.
- Use `bun outdated` to plan dependency updates. See [development](development.md).
- Pull the latest base image for security patches and rebuild.
- Check host disk space with `df -h`.
- Verify `/readyz` in all three roles.
- Review unhandled errors in Sentry if configured.
- Simulate an incident to verify that Prometheus alerts fire as expected.

## Health check and monitoring

```bash
# Liveness for all roles
curl http://localhost:3000/livez   # {"status":"live","role":"scheduler"}
curl http://localhost:3001/livez   # {"status":"live","role":"worker"}
curl http://localhost:3002/livez   # {"status":"live","role":"web"}

# Readiness
curl http://localhost:3000/readyz
curl http://localhost:3001/readyz
curl http://localhost:3002/readyz

# PostgreSQL and Redis health without HEALTH_TOKEN
curl http://localhost:3000/health

# Sample metrics. Missing bearer or unset HEALTH_TOKEN returns 401.
curl -H "Authorization: Bearer $HEALTH_TOKEN" http://localhost:3000/metrics | grep scheduler
```

`/readyz` checks PostgreSQL and Redis. See the dashboard or worker logs for WhatsApp status. The Dockerfile's `HEALTHCHECK` calls `/readyz` via `bun -e` inside the container, in both Coolify and Compose.

To smoke-test the web role with PostgreSQL and Redis, start it without the worker. This requires no QR scan.

```bash
cp .env.docker.example .env   # Set DATABASE_URL and REDIS_URL
docker compose up -d --build reminder-web
curl -sS http://127.0.0.1:3002/livez
curl -sS http://localhost:3002/readyz   # PostgreSQL and Redis only
```

### Monitoring

All roles expose Prometheus text at `/metrics`. The recommended scrape interval is 15–30 seconds.

<a id="alert-telegram"></a>
#### Operator alerts on Telegram

A logged-out bot cannot warn anyone over WhatsApp, so point `ALERT_WEBHOOK_URL` at a channel outside it. The webhook body is JSON with a `text` field, which Telegram's `sendMessage` accepts as is:

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token. Send the bot any message (or add it to a group).
2. Read the chat ID from `https://api.telegram.org/bot<TOKEN>/getUpdates` (`message.chat.id`; groups are negative).
3. Set `ALERT_WEBHOOK_URL=https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<CHAT_ID>` on the `worker` or `all` role and restart it, or configure `botHealth.alertWebhookUrl` live in **Settings → Kesehatan Bot & Alert** (SSRF-guarded on both save and delivery).

### Live operational settings, outage recovery, and queued health reports

Non-secret operational thresholds can be tuned live in the Web Admin **Settings** page (`GET`/`PATCH /api/v1/settings`), persisted in PostgreSQL and propagated across `web`, `scheduler`, and `worker` via Redis version invalidation without container restarts:

- **Outage-gated recovery notices:** Routine WhatsApp WebSocket reconnections stay silent on admin phones. A WhatsApp recovery message is sent only when the preceding disconnect lasted at least `botHealth.minOutageMinutes` (default `30`; set `0` to disable recovery notices completely). Disconnect and ready timestamps are stored in Redis so outages spanning restarts are still measured.
- **Queued scheduled health reports:** Supports `off`, `daily` at `HH:MM` (default `daily` at `06:00`), or `interval_hours` every `N` hours. The `scheduler` role enqueues `health_report` jobs onto `reminder-outbound` so the `worker` role delivers them on WhatsApp in both single-process and split-role deployments.
- **Immediate incident alerts:** Actionable incidents (`logged_out`, `reconnect_exhausted`, `pairing_wait`, `reachout_restricted`, and cooldown-gated delivery failure bursts) continue alerting immediately with Redis-backed cooldowns (`botHealth.failureAlertCooldownMinutes`).
- **Anti-Ban & Wave Pool pacing:** Live-tunable under **Settings → Anti-Ban & Wave**. Interactive replies and `urgent` 1:1 notifications use the fast lane (zero wave delay, high BullMQ priority), while scheduled reminders, `normal`/batch notifications, and `#broadcast` blasts are atomically partitioned in Redis across 5-minute Wave pools (`antiBan.waveCapacity`, default 20 recipients/wave) with jittered intra-wave BullMQ delays, randomized global inter-message spacing (`antiBan.globalMinDelayMs`–`antiBan.globalMaxDelayMs`, default 4–8s), faster trusted per-number spacing for Verified contacts, daily seeded recipient shuffling, wave-relative SLA expiration (`scheduledReleaseAtMs + slaMs`), and live ack-463 block TTL (`antiBan.reachoutBlockTtlHours`, default 24h). Delayed wave jobs appear in `delayed` counts on `GET /api/v1/ops/queues` and `GET /api/v1/overview`.
- **Schedules & Mute Policy (`#cuti` / `#aktif`):** Live-tunable under **Settings → Jadwal & Mute** (`schedules.muteApprovalPolicy`, default `auto_approve` with zero admin WhatsApp `leave_ok_<id>` spam; `schedules.maxSelfServiceMuteDays`, default 14; `schedules.reminderSlaMinutes`, default 15; plus global reminder defaults `schedules.defaultAckMode`, `schedules.defaultAckKeywords`, `schedules.defaultFollowupStrategy`, `schedules.defaultFollowupIntervalMinutes`, `schedules.defaultFollowupIntervals`, `schedules.defaultMaxFollowups`, `schedules.defaultFollowupTemplate`, and `schedules.defaultConfirmedTemplate`). Employees send `#cuti` (aliases `#izin`, `#jeda`) with 0 args to mute today and immediately stop active follow-ups, or `#cuti <besok|3h|3 hari|weekday|DD-MM[-YYYY]|YYYY-MM-DD> [note]` to mute through a target date and auto-resume on `endDate + 1`. Indefinite `#pause` maps cleanly to time-bounded `#cuti`, `#aktif` (aliases `#resume`, `#on`) ends active self-service mutes early, and Menara sync automatically maintains and lifts `menara_sync` mutes when `MenaraPegawai.status` leaves or returns to `AKTIF`.
- **Generic Reminder Engine & Natural Reply Confirmation:** The scheduler evaluates active reminder definitions matching the current `HH:MM` and schedule rule (`once`, `weekly`, or `monthly` including `first_workday`/`last_workday`) before querying users (zero full-user scans on idle minutes), then batch-fetches Verified contacts, active Mute windows, and `ReminderCompletion` rows while applying per-reminder `respectHolidays`, `respectWorkingDays`, and `respectMute` flags. Outbound deliveries persist `wa_message_id` so quote-replying to a specific reminder bubble confirms that exact reminder; unquoted valid replies confirm the most recently delivered pending reminder (LIFO) according to `ackMode` (`any_reply`, `keyword`, or one-way `none`). Legacy numeric quick-reply codes `2`/`3`/`4` and non-admin `#setwaktu` are retired.

The URL contains the bot token: keep it in the secret store, not in Git. Alerts are rate-limited per kind by `FAILURE_ALERT_COOLDOWN_MS`.

<a id="metrik-utama"></a>
#### Key metrics

| Metric | Type | Meaning | Threshold |
| --- | --- | --- | --- |
| `scheduler_tick_duration_seconds` | histogram | Duration of one scheduler tick | Normal p99 is below 2 s. Sustained p99 over 10 s can indicate slow database queries or a large user population |
| `reminders_sent_total` | counter | Reminders sent, labeled only by `kind` | Expect activity during scheduled workday sends. Zero outside the schedule is normal |
| `handler_errors_total` | counter | Inbound message handler errors, without labels | Normally close to zero |
| `web_http_requests_total` | counter | Web-role HTTP requests by `method`, `route`, and `status` | A spike in 5xx responses at `/api/v1/auth/login` can indicate brute-force attempts |
| `wa_reconnect_attempts_total` / `wa_reconnect_failures_total` / `wa_reconnect_success_total` | counter | Baileys reconnect cycles | Rising failures can indicate a connection or account issue |
| `messages_failed_total` | counter | Failed sends by `stage`, including `send` and, since P1-4, `send_<class>` for non-retryable failures such as `send_restriction`, `send_auth`, and `send_capping` | Compare with `reminder_deliveries.last_error` |
| `wa_outbound_queue_depth` | gauge | Internal outbound queue | Sustained growth can indicate strict throttling or a slow worker |
| `wa_session_up` | gauge | 1 when the WhatsApp session is ready, 0 otherwise | Persistent zero outside maintenance indicates a down session |
| `wa_zombie_connections_total` | counter | Observations of a socket that appears ready but emits no events. Observation does not trigger reconnection | Continued increases can indicate a manual reconnect is needed |
| `notification_webhook_total` | counter | Callback attempts by `result` (`delivered`, `http_error`, `failed`, or `blocked`) | `http_error` intentionally increments `failed` too |
| `notification_webhook_latency_seconds` | histogram | Duration of a callback attempt by `result` | High p99 can indicate a slow receiver |
| `notification_webhook_exhausted_total` | counter | Callbacks that exhausted retries | If nonzero, check `recentNotificationFailures` in `GET /api/v1/ops/queues` |

Example queries include `histogram_quantile(0.99, rate(scheduler_tick_duration_seconds_bucket[5m]))`,
`rate(reminders_sent_total[5m])`,
`rate(web_http_requests_total{status=~"5.."}[5m])`.

<a id="aturan-alert-yang-disarankan"></a>
#### Suggested alerts

```yaml
# Zero is normal outside work hours and on holidays.
# Restrict the expression to sending windows to avoid off-schedule alerts.
- alert: NoRemindersSent
  expr: rate(reminders_sent_total[30m]) == 0
  for: 5m
  labels:
    severity: warning

# Scheduler tick p99 exceeds 10 s
- alert: SlowSchedulerTick
  expr: histogram_quantile(0.99, rate(scheduler_tick_duration_seconds_bucket[5m])) > 10
  for: 3m
  labels:
    severity: warning

# Worker readiness probe failed
- alert: WorkerNotReady
  expr: probe_success{job="reminder-worker-readyz"} == 0
  for: 2m
  labels:
    severity: critical
```

## Backup and restore

PostgreSQL stores business state, admins, token hashes, audit logs, and `whatsapp_auth_state`. Its backups retain Baileys sessions. Redis holds queues, throttling state, and temporary idempotency keys. Maintain Redis persistence and backups, and prevent duplicate replay during recovery.

Run these PostgreSQL examples only against the intended operator environment.

```bash
pg_dump "$DATABASE_URL" -Fc -f reminder-backup.dump
# Restore into a separate empty database.
pg_restore --dbname="$RESTORE_DATABASE_URL" --no-owner reminder-backup.dump
```

Set `RESTORE_DATABASE_URL` to the intended recovery target. Keep the scheduler and worker stopped during the restore test to prevent messages from sending. Verify the schema, auth `sessionId`, row counts, and health before cutover. Set the backup schedule, retention, and offsite storage for your installation.

## Rollback

```bash
git log --oneline -5
git checkout <commit-sebelumnya>
docker compose build
docker compose up -d --no-deps reminder-web reminder-scheduler reminder-worker
```

For a destructive migration, use a backup from before the migration.

```bash
# Back up on the database host before a destructive migration.
pg_dump -U reminder reminder > backup_$(date +%Y%m%d_%H%M%S).sql

# Restore
psql -U reminder reminder < backup_20260502_120000.sql
```

See [migrations](migrations.md) for any migration-specific rollback SQL.

On Coolify, choose the previous image under **Rollback** in the application instead of rebuilding. The move from Fastify to TanStack Start (ADR 0008) changed no schema, so the image from before it runs on the current database.

Verify that the old image supports the new schema. Destructive migrations require manual recovery. Restore a verified backup to a separate target with operator approval.

### Multi-bot upgrade & cutover procedure

Coordinate deployments of the TanStack Start web build (`apps/web/dist`), server (`apps/server`), shared domain (`packages/domain`), scheduler, and worker so all roles run the same multi-bot version **before** adding or enabling a second WhatsApp sender.

1. **Back up PostgreSQL** (preserving `whatsapp_auth_state`) and verify no legacy single-bot worker can still consume the Redis queues.
2. **Apply migrations** (`bun run prisma:migrate`):
   - `20261227120000_whatsapp_bots_primary` adopts the existing default WhatsApp session as `bot_default` without re-pairing and configures `whatsapp_sender_config`.
   - `20261227130000_whatsapp_sender_bindings` backfills existing `reminder_definitions`, `api_keys`, `reminder_deliveries`, `notifications`, `auto_resend_state`, and `pending_reminder_context` rows onto `bot_default`.
   - `20261227140000_user_bot_trust` copies existing verified employees onto `bot_default` only; secondary bots start cold.
3. **Verify zero drift and reconciliation:** confirm `bot_default` is active and primary, row counts match, and no unmatched/null `bot_id` rows remain.
4. **Deploy updated `web`, `scheduler`, and `worker` roles together** (or combined `all` role). Confirm `web` proxies `/api/v1/wa/bots*` via `WORKER_HEALTH_URL` with `HEALTH_TOKEN` in split mode and `scheduler` returns `404` on `/wa/*`.
5. **Enable secondary accounts** only after the upgraded single-account stack is healthy.

#### Multi-bot rollback paths

- **Before any multi-bot work (only `bot_default` exists and no secondary bot has been paired or assigned):** rolling back to the previous image requires verifying that the previous release is compatible with the additive `whatsapp_bots`, `whatsapp_sender_config`, `user_bot_trust`, and nullable `bot_id` columns and that no queued jobs rely on multi-bot fields.
- **After multi-bot work (a secondary bot has been paired, assigned, or queued):** do **not** run a legacy single-bot worker against the shared queues. Instead, pause dispatch (stop `reminder-scheduler` and `reminder-worker` or disable affected bots), retain `whatsapp_auth_state` credentials and all PostgreSQL `bot_id` assignments intact, and either restore a compatible multi-bot worker build or fix forward.

## Incident playbook

<a id="whatsapp-terputus"></a>
### WhatsApp disconnected

**Symptoms** include stopped reminders, `connection`, `close`, or `logout` in worker logs, or `logged_out`, `reconnect_exhausted`, or `pairing_wait` sent to `ALERT_WEBHOOK_URL`. All three roles return `checks.whatsapp: "skipped_web"` when PostgreSQL and Redis are healthy. Check the worker logs or dashboard for socket status.

**Steps**

1. Check the worker logs for the disconnect reason.
   ```bash
   docker compose logs --tail=100 reminder-worker | grep -i "connection\|close\|logout\|exhausted"
   ```
2. For `loggedOut` (401), check **Linked Devices** on the bot's phone and scan a new QR code from the worker logs or dashboard. The session is stored in PostgreSQL, so leave volumes in place. A 401 logout requires manual re-linking.
3. For a temporary network error, the worker reconnects automatically up to eight times, then pauses about 15 minutes. Avoid repeated restarts.
4. If the worker is crash-looping, investigate out-of-memory errors or fatal startup errors, then run `docker compose restart reminder-worker`.
5. BullMQ retries jobs interrupted by the disconnect. Jobs past their SLA become `EXPIRED`, so expect missed sends during downtime.

<a id="decision-tree-insiden-pengiriman"></a>
### Delivery incident decision tree

Use observed evidence to choose a response. If you see acknowledgement 463 or another sign of account restriction, do not restart, log out, or re-pair; wait and leave the session connected. An inbound message or an audited operator decision lifts suppression.

| Evidence | Meaning | Action |
| --- | --- | --- |
| `/readyz` returns 503 due to a failing `db` or `redis` check | Dependency unavailable | Follow the database or Redis playbook |
| `Reconnect exhausted` log and `reconnect_exhausted` alert | Reconnect attempts are exhausted and a long retry delay is scheduled | Wait for the retry window and avoid repeated restarts |
| `logged_out` alert or 401 in logs | Session revoked | Re-link once over QR. Use a pairing code only if QR fails |
| `pairing_wait` alert for more than 5 minutes | Pairing still pending | Scan the dashboard QR, one attempt per interval |
| Acknowledgement `463` in logs or `reachout_restricted` alert | Outreach to the number is restricted | Wait for an inbound reply. Do not clear suppression silently; audit any operator decision to clear suppression |
| `FAILED` rises with an `open` socket and no 463 | Message content, throttling, or recipient issue | Follow the high delivery failure rate playbook |
| Caller gets `409 callback_secret_missing` | Its API key has no usable webhook secret and `NOTIFY_WEBHOOK_SECRET` is empty | Rotate the webhook secret on the API key and hand it to the integration over a secure channel |
| `failed` callback | Integration callback issue | Check the receiver and the webhook queue |

<a id="antrean-menumpuk"></a>
### Queue backlog

**Symptoms** include growth in `LLEN bull:reminder-outbound:wait`, deliveries stuck in `QUEUED`, or reminders delayed past `REMINDER_SLA_MINUTES`.

**Steps**

1. Verify that the worker is running and healthy.
   ```bash
   curl http://localhost:3001/readyz
   docker compose ps reminder-worker
   ```
2. Check for processing errors.
   ```bash
   docker compose logs --tail=200 reminder-worker | grep -i "error\|fail"
   ```
3. Check throttling. High `THROTTLE_MIN_MS` and low `OUTBOUND_CONCURRENCY` can produce a backlog at high volume. Adjust if the queue cannot drain before the SLA.
4. Summarize the most common failure reasons.
   ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '1 hour'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC;
   ```
5. Treat today's `EXPIRED` deliveries as final. Resolve the root cause before the next send window.

<a id="db-tidak-terjangkau"></a>
### Database unavailable

**Symptoms** include a 503 from `/readyz`, Prisma connection errors in every role, and missing new delivery records.

**Steps**

1. Check the external storage stack or Coolify resource that runs PostgreSQL.
2. Start PostgreSQL if it is stopped. If the volume is full, investigate disk usage.
   ```bash
   df -h
   docker system df
   ```
3. If PostgreSQL is running but refuses connections, check the number of active connections.
   ```bash
   psql "$DATABASE_URL" -c "SELECT count(*) FROM pg_stat_activity;"
   ```
4. All roles reconnect through Prisma's connection pool when PostgreSQL is available again. Verify readiness.
   ```bash
   curl http://localhost:3000/readyz
   curl http://localhost:3001/readyz
   ```
5. For critical recipients who missed a reminder window, enqueue an ad hoc test via `POST /api/v1/reminders/:id/test`.

<a id="redis-tidak-terjangkau"></a>
### Redis unavailable

**Symptoms** include a 503 from `/readyz`, paused BullMQ workers, enqueue failures, and failing throttling.

**Steps**

1. Check the external storage stack or Coolify resource that runs Redis.
2. If the storage stack uses append-only file (AOF) persistence, wait for `Ready to accept connections` in the Redis logs.
3. When Redis is back, BullMQ reconnects automatically and the scheduler resumes at the next tick (within 60 seconds). Verify connectivity and readiness.
   ```bash
   redis-cli -u "$REDIS_URL" ping   # Expect PONG
   curl http://localhost:3000/readyz
   ```
4. In-flight jobs can reappear after a Redis outage. BullMQ job ID deduplication (`initial|{phone}|{reminderId}|{date}`) and the initial-delivery partial unique index on `(phone, date, reminder_id)`, excluding `FAILED` rows, prevent duplicate sends.

<a id="tingkat-kegagalan-delivery-tinggi"></a>
### High delivery failure rate

**Symptoms** include `FAILED` greater than 5% of `SENT` in `/api/v1/overview` and a rising `handler_errors_total`.

**Steps**

1. Summarize failure reasons.
   ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '2 hours'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC
   LIMIT 10;
   ```
2. For `WhatsApp not connected`, follow the WhatsApp disconnected playbook.
3. For Baileys send errors such as `not-authorized` or `rate-limit`, check for account restrictions. Increase `THROTTLE_MIN_MS`, reduce `OUTBOUND_CONCURRENCY`, or pause sends for a cooldown.
4. For write failures, follow the database unavailable playbook.
5. `FAILED` deliveries need manual follow-up. For critical reminders, use `POST /api/v1/reminders/:id/test` after resolving the cause.

<a id="troubleshooting-ringkas"></a>
### Troubleshooting

| Symptom | Common cause | Action |
| --- | --- | --- |
| Worker keeps restarting or is unready | QR code pending or PostgreSQL or Redis is unhealthy | Check `docker compose logs -f reminder-worker` and `/readyz` |
| No QR code in logs | `BAILEYS_PRINT_QR_IN_TERMINAL` is disabled or the session is still valid | Set it to `true` or open the QR code in the dashboard (`GET /api/v1/wa/qr`) |
| Session disappears on each deploy | `DATABASE_URL` changes between deployments | Use the same PostgreSQL database across the three roles and deployments |
| Migrations fail at startup | Database unavailable or schema conflict | Run `docker compose exec reminder-scheduler bunx prisma migrate deploy`, or run `DATABASE_URL=... bunx prisma migrate deploy` outside the container |
| Port conflict | Another process uses the host port | Change the Compose port mapping, for example to `"13000:3000"` |

<a id="eskalasi"></a>
### Escalation

| Severity | Condition | First responder | Escalate to |
| --- | --- | --- | --- |
| P1 — Critical | WhatsApp cannot re-link or the database is down for over 15 minutes | On-call operator | Team lead and bot account owner |
| P2 — High | Queue backlog exceeds 30 minutes or failure rate exceeds 20% | On-call operator | Team lead |
| P3 — Medium | Slow scheduler ticks or isolated delivery failure | On-call operator | — |
| P4 — Low | One user does not receive a reminder | Team member | — |

Contact the [operator](mailto:izzudin609@gmail.com).

<a id="pemulihan-privasi-csv-di-git-history"></a>
### Removing employee CSV data from Git history

Employee names and phone numbers in `database_pegawai*.csv` were previously committed. The files are currently untracked, but older clones can retain the data. A history rewrite is destructive and invalidates existing clones. Coordinate downtime with all collaborators.

1. Back up the repository with `git clone --mirror . ../new-reminder-backup.git`.
2. Confirm the working tree is clean, then filter the affected paths.
   ```bash
   pip install git-filter-repo
   git filter-repo --invert-paths \
     --path database_pegawai.csv \
     --path database_pegawai_nomor_nama.csv \
     --path graphify-out \
     --path scratch --force
   ```
3. `git push --force --all && git push --force --tags`
4. Tell collaborators to clone again or run `git fetch && git reset --hard origin/main`.
5. Import new employee data from a local file with `bun run users:import -- /path/lokal/database_pegawai.csv`. Keep the file ignored and out of Git.

Only an explicit operator decision and coordination across all clones can authorize this history rewrite.

## Recovery

<a id="pairing-pertama-kali"></a>
### First-time pairing

1. Follow the worker logs with `docker compose logs -f reminder-worker`. The QR code appears when `BAILEYS_PRINT_QR_IN_TERMINAL=true`.
2. On the bot's phone, open **Linked Devices → Link a Device** in WhatsApp and scan the QR code. Look for `WhatsApp connection open` in the logs.
3. Link from an office or residential network on the first attempt. WhatsApp can reject data center or VPS IP addresses.
4. Prefer the QR code. Pairing codes (`BAILEYS_PAIRING_CODE=true` and `BAILEYS_PAIRING_PHONE=628xxxxxxxxxx`) are experimental. If a code fails, switch back to QR and avoid repeated attempts in quick succession.
5. A dashboard admin can open WhatsApp status to retrieve the worker QR code through `GET /api/v1/wa/qr`. This requires an admin session.

If the QR code expires, run `docker compose restart reminder-worker` once and scan again.
If the logs show acknowledgement 463, wait without restarting.

<a id="pairing-passkey-browser-import"></a>
### Pairing when WhatsApp demands a passkey

Some accounts, including ones that ever created a passkey or reserved a username, answer every QR or pairing-code link with "Continue on WhatsApp Web… you may need to scan another QR code to use your passkey". Baileys cannot complete that step ([WhiskeySockets/Baileys#2672](https://github.com/WhiskeySockets/Baileys/issues/2672)): the logs show `failed to ack notification` after the scan and the link never finishes. Use a separate bot number without a passkey when you can. Otherwise, log in through real WhatsApp Web and import that linked device:

You need a computer whose Chrome can complete the passkey, with Node.js 22+ (Node 24 supported for `wa-browser-capture.cjs`) and SSH access to the bot host. The passkey usually lives on the phone, so that computer needs Bluetooth: a Mac works, while a desktop PC without Bluetooth only offers a USB security key.

**One command (recommended).** Add this once to the computer's shell profile, using your SSH host and the repository path on it:

```bash
wa-relink() {
  local f; f=$(mktemp) || return
  ssh -n bot-host 'cat Projects/01-active/new-reminder/scripts/wa-relink.sh' > "$f" &&
    bash "$f" bot-host Projects/01-active/new-reminder
  rm -f "$f"
}
```

Then stop the bot (roles `all` or `worker`), run `wa-relink`, and start the bot again. The script:

1. Runs `bun run wa:import-browser -- --check` on the host, which refuses while a bot process still holds the session (the Redis session lock, released on shutdown and otherwise expiring 30 seconds after the process stops).
2. Opens Chrome with a throwaway profile on WhatsApp Web. Scan the QR and finish the passkey; do not log out. It re-reads the keys, with the window still open, until they pass the same checks the import makes, then closes Chrome and deletes the profile.
3. Streams the capture through SSH into `bun run wa:import-browser -- -`. Nothing is written to disk on either side. The host moves the current rows to `<session>.bak-<timestamp>`, writes the new ones, opens a verification socket, and restores the backup if WhatsApp does not accept the session (for example status 401 or 428). Only the newest backup is kept.

**Coolify / Docker deployment.** Keep the single application with role `all`; do not exec into the production container, because the check refuses while it holds the session. Instead:

1. Run `WA_DOCKER_APP=<application-uuid> scripts/wa-relink.sh <ssh-host>` and confirm the prompt. The script stops the container itself (`docker update --restart=no` + `docker stop`); stopping from Coolify deletes the container, and with it the environment the import needs. The dashboard is down until step 3.
2. The script waits up to about a minute for the owner key to expire, then runs `wa:import-browser` in a throwaway `docker run --rm` container built from the application's own image, network and environment, and reads the capture script from that image, so no checkout on the host is needed. Secrets never touch disk.
3. Start the application from Coolify (it creates a fresh container).

Run `scripts/wa-relink.sh` from a local clone of the repository (the host has no checkout to `cat` it from). This needs an image built after `wa-browser-capture.cjs` was added to the `Dockerfile`.

**Manual fallback.** Run `umask 077; node wa-browser-capture.cjs ~/wa-capture.json` on the computer, copy the file to the host, delete the local copy, then run `bun run wa:import-browser -- /path/to/wa-capture.json` with the bot stopped and `shred -u` the file. Add `--dry-run` to validate a capture without writing, `--no-verify` to skip the verification socket, and `--force` only when you are sure no process owns the session.

The capture file is a live session: never commit, paste, or upload it. The import keeps the browser's linked device, so it appears as Chrome under Linked Devices; removing that device logs the bot out. Some accounts are asked for the passkey again on every connection (status 428); the import cannot help them. The extraction is ported from the unmerged Baileys PR #2676 and breaks if WhatsApp Web changes its storage. Contact and chat-state sync keys are not imported, so logs show `regular blocked on missing key`; sending is unaffected.

<a id="di-mana-sesi-disimpan"></a>
### Session storage

Baileys stores auth state in the PostgreSQL table `whatsapp_auth_state` under `BAILEYS_SESSION_ID` (default `default`).

- Sessions survive restarts, rebuilds, and container recreation as long as the database stays the same. No application volume is required to preserve them.
- The `baileys_auth` volume at `/app/.baileys_auth` is a legacy artifact and can be left in place without a backup.
- `docker compose down -v` leaves WhatsApp sessions in PostgreSQL.
- Keep one worker per WhatsApp account. Assign distinct `BAILEYS_SESSION_ID` values to workers in multi-instance setups.

<a id="paksa-login-ulang-re-link"></a>
### Force a new login (re-link)

Run this only to recover a broken session, change accounts, or log out intentionally. It deletes the active WhatsApp session.

```bash
docker compose stop reminder-worker
# Use a new container because exec requires a running container.
docker compose run --rm --no-deps reminder-worker sh -c \
  'bunx prisma db execute --stdin' <<'SQL'
DELETE FROM whatsapp_auth_state WHERE session_id = 'default';
SQL
docker compose start reminder-worker
docker compose logs -f reminder-worker   # Look for the new QR code
```

Logging out from the phone under **Linked Devices → Log out** also ends the session. The worker receives the logout event, clears its own state, and displays a new QR code.

An operator resets or re-links sessions only when recovery requires it. Bootstrap the admin with the root script. After recovery, verify authentication and CSRF, the role, readiness, and outbox status before resuming sends.
