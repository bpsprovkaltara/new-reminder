# Runbook

## Monitoring

### Prometheus metrics

All roles expose `/metrics` in Prometheus text format. Recommended scrape interval: 15–30 seconds.

#### `scheduler_tick_duration_seconds` (histogram)

Measures how long each scheduler tick takes to process (eligibility checks + enqueue calls).

- **Normal**: p99 < 2 s.
- **Alert threshold**: p99 > 10 s consistently.
- **High value means**: DB queries are slow, or a large number of users are being evaluated. Check `reminder_deliveries` table size and DB connection pool.
- **Sample query**: `histogram_quantile(0.99, rate(scheduler_tick_duration_seconds_bucket[5m]))`

#### `reminders_sent_total` (counter)

Total reminder messages successfully sent, labeled by `reminder_id` and `kind` (`initial` / `followup`).

- **Normal**: non-zero rate during scheduled send windows on working days.
- **Alert**: rate drops to zero during a business-day send window.
- **Sample query**: `rate(reminders_sent_total[5m])` — messages per second.

#### `handler_errors_total` (counter)

Total errors in the WhatsApp message handler, labeled by `error_type`.

- **Normal**: near zero. Occasional spikes on malformed messages are acceptable.
- **Alert**: sustained non-zero rate suggests a bug in command handling or a DB connectivity issue.
- **Sample query**: `rate(handler_errors_total[5m])`

#### `web_http_requests_total` (counter)

Total HTTP requests to the web role, labeled by `method`, `route`, and `status_code`.

- **Normal**: low 5xx rate (< 0.1% of total requests).
- **Alert**: spike in 5xx on `/api/v1/auth/login` may indicate a brute-force attempt — check rate limiter logs.
- **Sample query**: `rate(web_http_requests_total{status_code=~"5.."}[5m])`

### Suggested alert rules

```yaml
# No reminders sent in 30 minutes (business hours only)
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

# Worker readiness probe fails
- alert: WorkerNotReady
  expr: probe_success{job="reminder-worker-readyz"} == 0
  for: 2m
  labels:
    severity: critical
```

---

## Incident playbooks

### WhatsApp disconnected

**Symptoms**: `/readyz` on worker shows `"whatsapp":"connecting"` or `"disconnected"`. No reminders sent. `handler_errors_total` may spike. `ALERT_WEBHOOK_URL` receives a disconnect notification.

**Steps**:

1. Check worker logs for the disconnect reason:
  ```bash
   docker compose logs --tail=100 reminder-worker | grep -i "connection\|close\|logout"
  ```
2. If reason is `loggedOut` — the session was terminated from the phone. Re-link is required. Remove only the WhatsApp auth storage, not database or Redis volumes:
  ```bash
   docker compose stop reminder-worker
   docker volume rm new-reminder_baileys_auth
   docker compose start reminder-worker
   docker compose logs -f reminder-worker   # scan the new QR
  ```
  If production uses the host bind mount, clear that directory instead of removing a Docker volume:
  ```bash
   docker compose stop reminder-worker
   sudo find /opt/new-reminder/baileys_auth -mindepth 1 -maxdepth 1 -exec rm -rf {} +
   docker compose start reminder-worker
   docker compose logs -f reminder-worker   # scan the new QR
  ```
3. If reason is a transient network error — the worker auto-reconnects. Wait 60 s and recheck `/readyz`.
4. If the worker is crash-looping — check for OOM or a fatal startup error in logs, then restart:
  ```bash
   docker compose restart reminder-worker
  ```
5. BullMQ jobs active when the connection dropped are retried automatically. Jobs past their SLA are marked `EXPIRED` — this is expected data loss during downtime.

---

### Queue backed up

**Symptoms**: `LLEN bull:reminder-outbound:wait` growing. Deliveries stuck in `QUEUED`. Reminders delayed beyond `REMINDER_SLA_MINUTES`.

**Steps**:

1. Confirm the worker is running and healthy:
  ```bash
   curl http://localhost:3001/readyz
   docker compose ps reminder-worker
  ```
2. Check worker logs for processing errors:
  ```bash
   docker compose logs --tail=200 reminder-worker | grep -i "error\|fail"
  ```
3. Check outbound throttle — if `THROTTLE_MIN_MS` is high and `OUTBOUND_CONCURRENCY` is low, high message volume creates a natural backlog. Adjust these values if the queue does not drain before SLA.
4. Query the most common failure reasons:
  ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '1 hour'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC;
  ```
5. If jobs are past SLA for the current day, `EXPIRED` rows are expected — no manual action needed. Fix the root cause before the next send window.

---

### DB unreachable

**Symptoms**: `/readyz` shows `"db":"error"`. All roles log Prisma connection errors. No new deliveries written.

**Steps**:

1. Check PostgreSQL container:
  ```bash
   docker compose ps postgres
   docker compose logs --tail=50 postgres
  ```
2. If stopped, restart:
  ```bash
   docker compose start postgres
  ```
3. Check disk space — PostgreSQL stops if the data volume is full:
  ```bash
   df -h
   docker system df
  ```
4. If the DB is running but connections are refused, check active connection count:
  ```bash
   docker compose exec postgres psql -U reminder -c \
     "SELECT count(*) FROM pg_stat_activity;"
  ```
5. After the DB is reachable, application roles reconnect automatically via Prisma's connection pool. Verify:
  ```bash
   curl http://localhost:3000/readyz
   curl http://localhost:3001/readyz
  ```
6. For any reminder windows missed during the outage, use `/api/v1/reminders/:id/test` to manually enqueue critical users.

---

### Redis unreachable

**Symptoms**: `/readyz` shows `"redis":"error"`. BullMQ worker pauses. New jobs cannot be enqueued. Outbound throttle calls fail.

**Steps**:

1. Check Redis container:
  ```bash
   docker compose ps redis
   docker compose logs --tail=50 redis
  ```
2. Restart if stopped:
  ```bash
   docker compose start redis
  ```
3. Redis uses AOF persistence — on restart it replays the AOF log. Wait for `Ready to accept connections` in the Redis logs before proceeding.
4. After Redis is reachable, BullMQ reconnects automatically. The scheduler resumes enqueuing on the next tick (up to 60 s). Verify:
  ```bash
   redis-cli -u "$REDIS_URL" ping   # should return PONG
   curl http://localhost:3000/readyz
  ```
5. Jobs in-flight when Redis went down may be requeued as duplicates. BullMQ job ID deduplication (`initial|{phone}|{reminderId}|{date}`) prevents double-sends within the same day.

---

### High failure rate in deliveries

**Symptoms**: `FAILED` count in `/api/v1/overview` exceeds 5% of `SENT`. `handler_errors_total` rising.

**Steps**:

1. Query the most common failure reasons:
  ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '2 hours'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC
   LIMIT 10;
  ```
2. If error is `WhatsApp not connected` — follow the **WhatsApp disconnected** playbook.
3. If error is a Baileys send error (`not-authorized`, `rate-limit`) — the account may be restricted. Lower `THROTTLE_MIN_MS` and `OUTBOUND_CONCURRENCY`, or pause sending for a cooldown period.
4. If error is a DB write error — follow the **DB unreachable** playbook.
5. `FAILED` rows are not automatically retried. For critical reminders, use `/api/v1/reminders/:id/test` to manually enqueue affected phones after fixing the root cause.

---

## Escalation path


| Severity      | Condition                                       | First responder  | Escalate to                   |
| ------------- | ----------------------------------------------- | ---------------- | ----------------------------- |
| P1 — Critical | WhatsApp cannot re-link; DB down > 15 min       | On-call operator | Team lead + bot account owner |
| P2 — High     | Queue backed up > 30 min; failure rate > 20%    | On-call operator | Team lead                     |
| P3 — Medium   | Slow scheduler tick; isolated delivery failures | On-call operator | —                             |
| P4 — Low      | Single user not receiving reminders             | Team member      | —                             |


Contact: **[izzudin609@gmail.com](mailto:izzudin609@gmail.com)**

---

## Purge PII dari git history (CSV pegawai)

File `database_pegawai*.csv` (nama + nomor HP) pernah ter-commit dan kini di-untrack. Karena clone lama tetap memuat datanya, riwayat harus ditulis ulang. **Destruktif**: membatalkan semua clone existing; koordinasikan dengan seluruh kolaborator dan jalankan saat window tenang.

1. Backup: `git clone --mirror . ../new-reminder-backup.git`
2. Pastikan working tree bersih; jalankan:
   ```bash
   pip install git-filter-repo
   git filter-repo --invert-paths \
     --path database_pegawai.csv \
     --path database_pegawai_nomor_nama.csv \
     --path graphify-out \
     --path scratch --force
   ```
3. `git push --force --all && git push --force --tags`
4. Umumkan ke kolaborator: re-clone, atau `git fetch && git reset --hard origin/main`.
5. Import data pegawai berikutnya tetap bisa dari file lokal: `pnpm users:import -- /path/lokal/database_pegawai.csv` (path tidak boleh di-commit lagi; sudah ter-ignore).

## Scheduler leader lock

Sejak remediasi audit 2026-08-22, setiap tick scheduler mengambil/me-renew lock Redis `reminder:scheduler:leader:*` (TTL 90s, direnew tiap tick, dirilis saat shutdown). Replika kedua role `scheduler` akan idle (hanya memajukan bookkeeping menit) alih-alih double-dispatch reminder/health report. Jika scheduler terlihat "tidak jalan" padahal proses hidup:

1. Cek pemegang lock: `redis-cli GET reminder:scheduler:leader:default` (nilai = owner id proses), `PTTL` untuk sisa TTL.
2. Lock basi dari proses mati otomatis kedaluwarsa dalam ≤90 detik — tunggu sebelum restart manual.
3. Jangan hapus lock secara manual kecuali yakin tidak ada scheduler lain yang hidup.

---

## Scheduled maintenance checklist

Perform monthly, or before any major deployment or schema change.

- Review `reminder_deliveries` table size — archive rows older than 90 days if the table is large
- Review `admin_audit_logs` for unexpected admin or API key actions
- Rotate `WEB_JWT_ACCESS_SECRET` — update `.env`, restart web role (all active sessions are invalidated)
- Rotate `HEALTH_TOKEN` — update `.env` and any monitoring scrape configuration
- Revoke unused API keys via `POST /api/v1/api-keys/:id/revoke`
- Verify holiday data is current:
  ```sql
  SELECT date, name FROM holidays
  WHERE date >= CURRENT_DATE
  ORDER BY date
  LIMIT 10;
  ```
- Run `npm outdated` and plan dependency updates per `CONTRIBUTING.md`
- Pull latest base images for security patches:
  ```bash
  docker compose pull postgres redis
  ```
- Check host disk space: `df -h`
- Verify `/readyz` passes on all three roles
- Review Sentry (if configured) for unacknowledged errors
- Confirm Prometheus alert rules are firing correctly with a test incident
