# Deployment

## Environments


| Environment | Infrastructure                          | Notes                                                                   |
| ----------- | --------------------------------------- | ----------------------------------------------------------------------- |
| Local       | Single machine, `npm run dev` monolith  | Uses `.env`, Baileys QR in terminal                                     |
| Staging     | Docker Compose on a VPS                 | Mirrors production config; used for testing migrations and new features |
| Production  | Docker Compose on a VPS (or equivalent) | All roles separated; TLS via reverse proxy; `WEB_COOKIE_SECURE=true`    |
| Coolify     | `docker-compose.coolify.yml` + managed Postgres/Redis in the same project | See [`docker-deployment.md`](docker-deployment.md#9-coolify-postgresql--redis-terpisah) § 9 |


## Docker Compose full deploy

### Prerequisites on the server

- Docker Engine 24+
- Docker Compose v2
- At least 1 GB RAM free
- Ports 3000, 3001, 3002 accessible (or mapped behind a reverse proxy)

### Step-by-step

```bash
# 1. Clone the repository
git clone https://github.com/<org>/new-reminder.git
cd new-reminder

# 2. Create and populate the environment file
cp .env.example .env
nano .env
```

Fill in at minimum:

```env
NODE_ENV=production
DATABASE_URL=postgresql://reminder:strongpassword@postgres:5432/reminder
REDIS_URL=redis://redis:6379
PRIMARY_ADMIN=62812xxxxxxxx
WEB_JWT_ACCESS_SECRET=<output of: openssl rand -base64 48>
WEB_JWT_REFRESH_SECRET=<output of: openssl rand -base64 48>
WEB_COOKIE_SECURE=true
WEB_TRUST_PROXY=true
HEALTH_TOKEN=<output of: openssl rand -hex 32>
```

```bash
# 3. Build images and start all services
docker compose up -d --build

# 4. Verify all containers are running
docker compose ps

# 5. Tail logs for initial startup
docker compose logs -f reminder-worker
```

On first start the worker container prints a QR code. See the QR scan procedure below.

```bash
# 6. Verify migrations applied (runs automatically in CMD, but confirm)
docker compose exec reminder-worker npx prisma migrate deploy

# 7. Create the first web admin
docker compose exec reminder-web \
  node dist/src/scripts/bootstrap-web-admin.js admin@example.com 'StrongPassword123!'
```

## Environment variable checklist per role

### All roles (required)

- `DATABASE_URL` — PostgreSQL connection string
- `REDIS_URL` — Redis URL
- `NODE_ENV=production`
- `LOG_LEVEL=info`

### scheduler role

- `REMINDER_ROLE=scheduler`
- `PRIMARY_ADMIN` — for health report delivery
- `HEALTH_REPORT_HOUR` / `HEALTH_REPORT_MINUTE`
- `HOLIDAY_SYNC_ENABLED=true`
- `REMINDER_SLA_MINUTES`

### worker role

- `REMINDER_ROLE=worker`
- `PRIMARY_ADMIN`
- `BAILEYS_AUTH_DIR` — must match the mounted volume path
- `BAILEYS_PRINT_QR_IN_TERMINAL=true` (first run only)
- `THROTTLE_PROFILE` / `THROTTLE_MIN_MS` / `THROTTLE_JITTER_MS`
- `OUTBOUND_CONCURRENCY`
- `ALERT_WEBHOOK_URL` (optional, for disconnect alerts)

### web role

- `REMINDER_ROLE=web`
- `WEB_JWT_ACCESS_SECRET` (≥32 chars)
- `WEB_JWT_REFRESH_SECRET` (≥32 chars, different from access secret)
- `WEB_COOKIE_SECURE=true`
- `WEB_TRUST_PROXY=true` (when behind nginx/Caddy)
- `WEB_LOGIN_RATE_MAX` (suggest 5–10 in production)
- `SENTRY_DSN_WEB` (optional)

## First-run WhatsApp QR scan procedure

The Baileys session requires a one-time QR scan to link the bot to a WhatsApp account.

```bash
# Watch worker logs for the QR code
docker compose logs -f reminder-worker
```

1. Wait for a QR code to appear in the terminal output (ASCII art block).
2. Open WhatsApp on the phone that will act as the bot account.
3. Go to **Linked Devices → Link a Device**.
4. Scan the QR code. The log shows `WhatsApp connection open` on success.
5. Session credentials are written to the `baileys_auth` Docker volume and persist across container restarts.

Alternative login without scanning a QR:

```env
BAILEYS_PAIRING_CODE=true
BAILEYS_PAIRING_PHONE=628xxxxxxxxxx
```

Restart the worker and watch its logs. The worker prints a `pairingCode` value when no valid session exists. On the phone, open **Linked Devices → Link with phone number**, then enter the code from the worker log.

If the QR expires before scanning, restart the worker to generate a new one:

```bash
docker compose restart reminder-worker
```

To re-link (e.g., after a session reset), delete the auth volume and restart:

```bash
docker compose stop reminder-worker
docker volume rm new-reminder_baileys_auth
docker compose start reminder-worker
# Then scan the new QR printed in the logs
```

## Persisting WhatsApp session across redeploys

The WhatsApp session lives in `BAILEYS_AUTH_DIR` inside the worker container. In Docker, that path must be backed by persistent storage. If the storage is recreated on each CI/CD deployment, Baileys will generate a new QR or pairing code every time.

Recommended default:

```yaml
services:
  reminder-worker:
    environment:
      BAILEYS_AUTH_DIR: .baileys_auth
    volumes:
      - baileys_auth:/app/.baileys_auth

volumes:
  baileys_auth:
```

Operational rules:

- Do not run `docker compose down -v` during normal deployments. The `-v` flag deletes named volumes, including `baileys_auth`.
- Keep the Compose project/stack name stable. Docker Compose prefixes named volumes with the project name, so changing the stack name creates a different auth volume.
- Mount `baileys_auth` only on `reminder-worker`. Scheduler and web roles do not need WhatsApp credentials.
- Back up the volume before moving hosts or recreating the stack.

For CI/CD systems that recreate the Compose project name, use an external named volume:

```bash
docker volume create new_reminder_baileys_auth
```

```yaml
services:
  reminder-worker:
    volumes:
      - new_reminder_baileys_auth:/app/.baileys_auth

volumes:
  new_reminder_baileys_auth:
    external: true
```

For single-server deployments, a host bind mount is also acceptable:

```yaml
services:
  reminder-worker:
    volumes:
      - /opt/new-reminder/baileys_auth:/app/.baileys_auth
```

Create and restrict the directory on the host:

```bash
sudo mkdir -p /opt/new-reminder/baileys_auth
sudo chown -R 1000:1000 /opt/new-reminder/baileys_auth
sudo chmod 700 /opt/new-reminder/baileys_auth
```

## Rolling update procedure

```bash
# 1. Pull latest code
git pull origin main

# 2. Rebuild images without stopping running containers
docker compose build

# 3. Restart services one at a time
#    Start with web (stateless), then scheduler, then worker last
docker compose up -d --no-deps reminder-web
docker compose up -d --no-deps reminder-scheduler
docker compose up -d --no-deps reminder-worker

# 4. Apply any new migrations
docker compose exec reminder-worker npx prisma migrate deploy

# 5. Verify health
curl http://localhost:3000/readyz   # scheduler
curl http://localhost:3001/readyz   # worker
curl http://localhost:3002/readyz   # web
```

Wait for the worker `/readyz` to return `"whatsapp":"ok"` before considering the update complete.

## Rollback procedure

```bash
# 1. Identify the previous commit or image tag
git log --oneline -5

# 2. Check out the previous version
git checkout <previous-commit-or-tag>

# 3. Rebuild and restart
docker compose build
docker compose up -d --no-deps reminder-web reminder-scheduler reminder-worker
```

If the migration introduced a destructive schema change, restore from a backup taken before the migration:

```bash
# Take a backup before any migration with destructive changes
docker compose exec postgres \
  pg_dump -U reminder reminder > backup_$(date +%Y%m%d_%H%M%S).sql

# Restore
docker compose exec -T postgres \
  psql -U reminder reminder < backup_20260502_120000.sql
```

See `docs/data-migration.md` for rollback SQL if provided for specific migrations.

## Health check verification

After any deploy, confirm all roles are healthy:

```bash
# Liveness (all roles)
curl http://localhost:3000/livez   # {"status":"live","role":"scheduler"}
curl http://localhost:3001/livez   # {"status":"live","role":"worker"}
curl http://localhost:3002/livez   # {"status":"live","role":"web"}

# Readiness
curl http://localhost:3000/readyz
curl http://localhost:3001/readyz   # must show "whatsapp":"ok"
curl http://localhost:3002/readyz

# Full health (requires HEALTH_TOKEN if set)
curl -H "Authorization: Bearer <HEALTH_TOKEN>" http://localhost:3000/health

# Prometheus metrics sample
curl http://localhost:3000/metrics | grep scheduler
```

The worker `/readyz` returns HTTP 503 while WhatsApp is reconnecting — this is expected for up to ~30 seconds after a restart.

## Reverse proxy (nginx) for web role

Place the following in `/etc/nginx/sites-available/reminder-web`:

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

Enable and reload:

```bash
ln -s /etc/nginx/sites-available/reminder-web /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

Set in `.env`:

```env
WEB_COOKIE_SECURE=true
WEB_TRUST_PROXY=true
```
