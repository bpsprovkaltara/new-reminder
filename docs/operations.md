# Operasional new-reminder

## Environment

| Lingkungan | Infrastruktur | Catatan |
| --- | --- | --- |
| Local | Satu mesin, `bun run dev` (role `all`) | Pakai `.env`, QR Baileys di terminal |
| Staging | Docker Compose di VPS | Konfigurasi mencerminkan produksi; tempat menguji migrasi |
| Production | Docker Compose di VPS (atau setara) | Role terpisah; TLS via reverse proxy; `WEB_COOKIE_SECURE=true` |
| Coolify | `docker-compose.coolify.yml` + Postgres/Redis terpisah | Lihat [§ Coolify](#coolify-dengan-postgresqlredis-terpisah) |

`docker-compose.yml` hanya mendefinisikan tiga service aplikasi —
`reminder-scheduler` (host 3000), `reminder-worker` (host 3001), dan
`reminder-web` (host 3002), semuanya mengarah ke container port `3000`.
**PostgreSQL dan Redis tidak dijalankan compose ini.** File tersebut mengasumsikan
DB/Redis eksternal yang terjangkau dari jaringan Docker `storage_internal`
(pola repo `infrastructure`, kini diarsipkan di `04-archived/infrastructure` —
jika stack storage itu masih berjalan, cukup pastikan network-nya ada). Untuk
deployment mandiri dengan DB/Redis dikelola terpisah, pakai
[`docker-compose.coolify.yml`](../docker-compose.coolify.yml).

URL produksi, branch deploy dan kontak operator spesifik: diisi operator — belum ditetapkan dalam konfigurasi repo.

## Environment variables

DATABASE_URL dan REDIS_URL menunjuk layanan eksternal. PRIMARY_ADMIN mengatur admin WhatsApp; WEB_JWT_ACCESS_SECRET diperlukan dashboard dan minimum 32 karakter. Refresh bukan JWT kedua, melainkan token acak/hash. NOTIFY_WEBHOOK_SECRET menandatangani raw body callback; tanpa secret callback tidak aktif. Pilih secret melalui openssl rand -base64 48 dan simpan di environment operator, bukan repo/log.

### Variabel per role

Semua role (wajib): `DATABASE_URL`, `REDIS_URL`, `NODE_ENV=production`, `LOG_LEVEL=info`.
`REMINDER_ROLE` sudah diset per service di compose — jangan duplikasi di `.env`.

| Role | Variabel khas |
| --- | --- |
| `scheduler` | `PRIMARY_ADMIN`, `HEALTH_REPORT_HOUR`/`HEALTH_REPORT_MINUTE`, `HOLIDAY_SYNC_ENABLED=true`, `REMINDER_SLA_MINUTES` |
| `worker` | `PRIMARY_ADMIN`, `BAILEYS_SESSION_ID` (multi-instance), `BAILEYS_PRINT_QR_IN_TERMINAL=true` (first run), `THROTTLE_PROFILE`/`THROTTLE_MIN_MS`/`THROTTLE_JITTER_MS`, `OUTBOUND_CONCURRENCY`, `ALERT_WEBHOOK_URL` (opsional) |
| `web` | `WEB_JWT_ACCESS_SECRET` (≥32 karakter), `WEB_COOKIE_SECURE=true`, `WEB_TRUST_PROXY` (IP/CIDR proxy; default `loopback,uniquelocal`), `WEB_LOGIN_RATE_MAX` (sarankan 5–10 di produksi), `SENTRY_DSN_WEB` (opsional) |

`BAILEYS_AUTH_DIR` masih ada sebagai kompatibilitas lama, tetapi **bukan lagi
sumber state sesi** — lihat bagian berikutnya.

Template utama .env.example dan config authoritative apps/api/src/domain/config/env.ts. WEB_JWT_REFRESH_SECRET pada .env.docker.example lama tidak dibaca source. WEB_COOKIE_SECURE/WEB_TRUST_PROXY harus sesuai HTTPS dan reverse proxy; callback private IP hanya diizinkan melalui keputusan operator eksplisit.

## Build dan image

Dockerfile membangun API dan SPA dengan frozen lock. Dependency GitHub Packages memakai BuildKit secret github_token; token tidak menjadi ARG/image layer. Runtime membawa build API dan apps/web/.output/public; entrypoint melakukan Prisma migration/client setup sesuai source.

Compose hanya scheduler, worker dan web. PostgreSQL/Redis diprovisikan terpisah, bukan service postgres/redis pada file ini.

## Deploy procedure

```mermaid
flowchart LR
  DB[Siapkan DB dan Redis] --> Env[Environment dan build secret]
  Env --> Backup[Cadangkan state]
  Backup --> Build[Build image]
  Build --> Deploy[Deploy web scheduler worker]
  Deploy --> Health[Periksa readiness dan pairing]
```

### Prasyarat server

- Docker Engine 24+ dan Docker Compose v2.
- Minimal 1 GB RAM bebas.
- Port host 3000, 3001, 3002 dapat diakses (atau dipetakan di belakang reverse proxy).
- PostgreSQL dan Redis yang sudah berjalan dan terjangkau dari container
  (stack storage terpisah atau Coolify).

### Langkah

```bash
# 1. Clone repositori
git clone https://github.com/<org>/new-reminder.git
cd new-reminder

# 2. Siapkan environment
cp .env.docker.example .env
```

Isi minimal:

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
# 3. Build image dan jalankan semua service
docker compose up -d --build

# 4. Verifikasi semua container jalan
docker compose ps

# 5. Ikuti log awal (QR muncul di sini saat first run)
docker compose logs -f reminder-worker
```

Migrasi Prisma dijalankan otomatis oleh entrypoint: `scripts/docker-entrypoint.sh`
memanggil `bunx prisma migrate deploy` di **setiap role** sebelum boot (advisory
lock Prisma membuat start paralel terserialisasi, bukan balapan). Konfirmasi saja:

```bash
docker compose exec reminder-worker bunx prisma migrate deploy
```

Buat admin web pertama:

```bash
docker compose exec reminder-web \
  node apps/api/dist/domain/scripts/bootstrap-web-admin.js admin@example.com 'StrongPassword123!'
```

### Coolify dengan PostgreSQL/Redis terpisah

Gunakan [`docker-compose.coolify.yml`](../docker-compose.coolify.yml) bila
Postgres dan Redis bukan service di `docker-compose.yml`, melainkan resource
terpisah di Coolify (atau host lain) dalam project/jaringan Docker yang sama,
sehingga hostname di connection string terjangkau dari container
`reminder-scheduler`, `reminder-worker`, dan `reminder-web`.

#### Resource di Coolify

1. Dalam satu project, buat **PostgreSQL** dan **Redis** (resource bawaan Coolify).
2. Buat resource **Docker Compose** → arahkan ke repo ini.
3. Set **Compose file** ke `docker-compose.coolify.yml`.

#### Environment

- Isi **DATABASE_URL** dan **REDIS_URL** dengan connection string **internal**
  dari dashboard Coolify (host biasanya nama service Postgres/Redis di jaringan
  project, bukan `postgres`/`redis`).
- Variabel lain mengikuti `.env.example` (`PRIMARY_ADMIN`, `WEB_JWT_ACCESS_SECRET`,
  `HEALTH_TOKEN`, `WEB_COOKIE_SECURE=true` di belakang HTTPS,
  `BAILEYS_PRINT_QR_IN_TERMINAL=true`, dll.).
- `docker-compose.coolify.yml` memetakan variabel penting secara eksplisit
  dengan `${VAR}` sehingga nilai dari UI/secret Coolify ikut masuk container
  tanpa bergantung `env_file: .env`.
- Pastikan **ketiga** service aplikasi memakai URL yang sama ke satu Postgres
  dan satu Redis.

#### Jaringan & urutan start

- Resource Compose harus terhubung ke jaringan yang sama dengan Postgres/Redis
  (di Coolify biasanya otomatis dalam satu project).
- Tidak ada `depends_on` ke DB: deploy dulu Postgres + Redis, lalu stack
  aplikasi; `restart: unless-stopped` menutup race start awal.
- `reminder-scheduler` dan `reminder-worker` hanya `expose` port `3000`
  internal. Cukup `reminder-web` yang dipublish ke domain/ingress Coolify.

#### Migrasi & admin web

```bash
docker compose -f docker-compose.coolify.yml exec reminder-scheduler bunx prisma migrate deploy
docker compose -f docker-compose.coolify.yml exec reminder-web \
  node apps/api/dist/domain/scripts/bootstrap-web-admin.js admin@example.com 'StrongPassword123!'
```

Di Coolify, domain publik biasanya diarahkan hanya ke service `reminder-web`
pada container port `3000`.

#### Volume & backup

- Data Postgres/Redis dikelola Coolify — backup lewat fitur backup resource
  Coolify.
- Sesi WhatsApp ada di Postgres (`whatsapp_auth_state`) — ikut ter-backup
  bersama database. Volume `baileys_auth` pada compose Coolify adalah warisan
  lama dan tidak menyimpan state.
- Data hari libur, setting, dan audit log juga di Postgres — cukup backup DB.

### Reverse proxy nginx untuk role web

Simpan sebagai `/etc/nginx/sites-available/reminder-web`:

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

`.env` role web: `WEB_COOKIE_SECURE=true`, `WEB_TRUST_PROXY=true` (proxy di jaringan privat; tambahkan CIDR CDN bila ada).

### Rolling update

```bash
# 1. Tarik kode terbaru
git pull --ff-only

# 2. Build image tanpa menghentikan container lama
docker compose build

# 3. Restart satu per satu: web (stateless) → scheduler → worker terakhir
docker compose up -d --no-deps reminder-web
docker compose up -d --no-deps reminder-scheduler
docker compose up -d --no-deps reminder-worker

# 4. Migrasi sudah dijalankan entrypoint tiap role; konfirmasi:
docker compose exec reminder-worker bunx prisma migrate deploy

# 5. Cek kesehatan (lihat bagian berikutnya)
```

Tunggu `/readyz` worker mengembalikan `"whatsapp":"ok"` sebelum dianggap selesai.

## Scheduled tasks

### Scheduler leader lock

Sejak remediasi 2026-08-22, tiap tick scheduler mengambil/me-renew lock Redis
`reminder:scheduler:leader:*` (TTL 90 s, direnew tiap tick, dirilis saat
shutdown). Replika kedua role `scheduler` idle alih-alih double-dispatch. Bila
scheduler terlihat "tidak jalan" padahal proses hidup:

1. Cek pemegang lock: `redis-cli GET reminder:scheduler:leader:default`
   (nilai = owner id proses), `PTTL` untuk sisa TTL.
2. Lock basi dari proses mati kedaluwarsa otomatis dalam ≤90 detik — tunggu
   sebelum restart manual.
3. Jangan hapus lock manual kecuali yakin tidak ada scheduler lain yang hidup.

### Maintenance bulanan

Jalankan tiap bulan, atau sebelum deployment besar / perubahan skema:

- Tinjau ukuran tabel `reminder_deliveries` — arsipkan baris > 90 hari bila
  tabel membengkak.
- Tinjau `admin_audit_logs` untuk aksi admin/API key yang tidak wajar.
- Rotasi `WEB_JWT_ACCESS_SECRET` — perbarui `.env`, restart role web (semua
  sesi admin aktif gugur).
- Rotasi `HEALTH_TOKEN` — perbarui `.env` dan konfigurasi scrape monitoring.
- Cabut API key tak terpakai via `POST /api/v1/api-keys/:id/revoke`.
- Verifikasi data hari libur terkini:
  ```sql
  SELECT date, name FROM holidays
  WHERE date >= CURRENT_DATE
  ORDER BY date
  LIMIT 10;
  ```
- `bun outdated` — rencanakan pembaruan dependency per [development.md](development.md).
- Tarik image base terbaru untuk patch keamanan (di Dockerfile), lalu rebuild.
- Cek disk host: `df -h`.
- Pastikan `/readyz` lulus di ketiga role.
- Tinjau Sentry (bila dikonfigurasi) untuk error yang belum ditangani.
- Pastikan aturan alert Prometheus masih memicing dengan benar (uji insiden).

## Health check dan monitoring

```bash
# Liveness (semua role)
curl http://localhost:3000/livez   # {"status":"live","role":"scheduler"}
curl http://localhost:3001/livez   # {"status":"live","role":"worker"}
curl http://localhost:3002/livez   # {"status":"live","role":"web"}

# Readiness
curl http://localhost:3000/readyz
curl http://localhost:3001/readyz  # harus "whatsapp":"ok"
curl http://localhost:3002/readyz

# Health lengkap (butuh HEALTH_TOKEN bila diset)
curl -H "Authorization: Bearer <HEALTH_TOKEN>" http://localhost:3000/health

# Sampel metrik
curl http://localhost:3000/metrics | grep scheduler
```

`/readyz` worker mengembalikan 503 selama WhatsApp tersambung ulang — normal
hingga ±30 detik setelah restart (`start_period` compose worker: 180 s untuk
memberi waktu scan QR). Compose healthcheck memakai `node` memanggil `/readyz`
dari dalam container.

Uji cepat tanpa worker (hanya web + DB + Redis, tanpa scan QR):

```bash
cp .env.docker.example .env   # isi DATABASE_URL/REDIS_URL
docker compose up -d --build reminder-web
curl -sS http://127.0.0.1:3002/livez
curl -sS http://localhost:3002/readyz   # DB + Redis saja
```

### Monitoring

Semua role mengekspos `/metrics` (format teks Prometheus; interval scrape
15–30 s disarankan).

#### Metrik utama

| Metrik | Tipe | Arti | Ambang |
| --- | --- | --- | --- |
| `scheduler_tick_duration_seconds` | histogram | Durasi satu tick scheduler | Normal p99 < 2 s; waspada bila p99 > 10 s konsisten (DB lambat / user banyak) |
| `reminders_sent_total` | counter | Pesan reminder terkirim (label `reminder_id`, `kind`) | Non-zero di jam kirim hari kerja; nol = masalah |
| `handler_errors_total` | counter | Error handler pesan masuk (label `error_type`) | Normal mendekati nol |
| `web_http_requests_total` | counter | Request HTTP role web (label `method`, `route`, `status_code`) | Lonjakan 5xx di `/api/v1/auth/login` = indikasi brute force |
| `wa_reconnect_attempts_total` / `wa_reconnect_failures_total` / `wa_reconnect_success_total` | counter | Siklus reconnect Baileys | Failure terus naik = koneksi/akun bermasalah |
| `messages_failed_total` | counter | Gagalan kirim | Korelasikan dengan `reminder_deliveries.last_error` |
| `wa_outbound_queue_depth` | gauge | Antrean outbound internal | Membengkak = throttle terlalu ketat / worker lambat |

Contoh query: `histogram_quantile(0.99, rate(scheduler_tick_duration_seconds_bucket[5m]))`,
`rate(reminders_sent_total[5m])`,
`rate(web_http_requests_total{status_code=~"5.."}[5m])`.

#### Aturan alert yang disarankan

```yaml
# Tidak ada reminder terkirim dalam 30 menit (jam kerja)
- alert: NoRemindersSent
  expr: rate(reminders_sent_total[30m]) == 0
  for: 5m
  labels:
    severity: warning

# Tick scheduler p99 > 10 s
- alert: SlowSchedulerTick
  expr: histogram_quantile(0.99, rate(scheduler_tick_duration_seconds_bucket[5m])) > 10
  for: 3m
  labels:
    severity: warning

# Readiness worker gagal
- alert: WorkerNotReady
  expr: probe_success{job="reminder-worker-readyz"} == 0
  for: 2m
  labels:
    severity: critical
```

## Backup dan restore

PostgreSQL menyimpan bisnis, admin/token hash, audit dan whatsapp_auth_state; backup DB juga menjaga sesi Baileys. Redis mengandung antrean/throttle/idempotency sementara: pertahankan persistensi/backup resource operator dan cegah replay ganda saat pemulihan.

Contoh PostgreSQL (jalankan hanya di lingkungan operator yang dituju):

```bash
pg_dump "$DATABASE_URL" -Fc -f reminder-backup.dump
# Pulihkan ke database kosong terpisah, bukan menimpa produksi
pg_restore --dbname="$RESTORE_DATABASE_URL" --no-owner reminder-backup.dump
```

RESTORE_DATABASE_URL harus ditetapkan operator untuk target pemulihan. Uji restore tanpa menjalankan scheduler/worker yang dapat mengirim pesan. Verifikasi schema, auth sessionId, counts dan health sebelum cutover. Jadwal/retensi/offsite backup: diisi operator — belum ditetapkan di repo.

## Rollback

```bash
git log --oneline -5
git checkout <commit-sebelumnya>
docker compose build
docker compose up -d --no-deps reminder-web reminder-scheduler reminder-worker
```

Jika migrasi bersifat destruktif, restore dari backup yang diambil sebelum
migrasi:

```bash
# Backup sebelum migrasi destruktif (jalankan di host DB)
pg_dump -U reminder reminder > backup_$(date +%Y%m%d_%H%M%S).sql

# Restore
psql -U reminder reminder < backup_20260502_120000.sql
```

SQL rollback per migrasi (bila ada) tercatat di [`migrations.md`](migrations.md).

Pastikan image lama kompatibel schema terbaru; migrasi destructive tidak dibalik otomatis. Bila perlu pemulihan data, gunakan backup terverifikasi pada target terpisah dan keputusan operator.

## Playbook insiden

### WhatsApp terputus

**Gejala**: `/readyz` worker menunjukkan `"whatsapp":"connecting"` atau
`"disconnected"`. Tidak ada reminder terkirim. `ALERT_WEBHOOK_URL` menerima
notifikasi disconnect.

**Langkah**:

1. Periksa alasan disconnect di log worker:
   ```bash
   docker compose logs --tail=100 reminder-worker | grep -i "connection\|close\|logout"
   ```
2. Jika `loggedOut` — sesi diputus dari ponsel. Periksa **Linked Devices** di
   ponsel bot; link ulang dengan memindai QR baru (log worker atau dashboard).
   Tidak ada volume yang perlu dihapus — state sesi ada di database.
3. Jika error jaringan sementara — worker reconnect otomatis. Tunggu 60 s,
   cek ulang `/readyz`.
4. Jika worker crash-loop — periksa OOM atau fatal error startup, lalu
   `docker compose restart reminder-worker`.
5. Job BullMQ yang aktif saat koneksi putus di-retry otomatis. Job yang melewati
   SLA berakhir `EXPIRED` — kehilangan kirim seperti ini memang diharapkan
   selama downtime.

### Antrean menumpuk

**Gejala**: `LLEN bull:reminder-outbound:wait` tumbuh. Delivery mentok di
`QUEUED`. Reminder molor melewati `REMINDER_SLA_MINUTES`.

**Langkah**:

1. Pastikan worker hidup dan sehat:
   ```bash
   curl http://localhost:3001/readyz
   docker compose ps reminder-worker
   ```
2. Periksa error pemrosesan:
   ```bash
   docker compose logs --tail=200 reminder-worker | grep -i "error\|fail"
   ```
3. Cek throttle — `THROTTLE_MIN_MS` tinggi + `OUTBOUND_CONCURRENCY` rendah
   menciptakan backlog wajar pada volume besar. Sesuaikan bila antrean tidak
   habis sebelum SLA.
4. Rekap alasan gagal tersering:
   ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '1 hour'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC;
   ```
5. Baris `EXPIRED` untuk hari berjalan sudah tidak tertolong — tidak ada aksi
   manual. Bereskan akar masalah sebelum jendela kirim berikutnya.

### DB tidak terjangkau

**Gejala**: `/readyz` menunjukkan `"db":"error"`. Semua role log error koneksi
Prisma. Delivery baru tidak tertulis.

**Langkah**:

1. Postgres **tidak dikelola compose repo ini** — periksa stack storage
   (`infrastructure`) atau resource Coolify tempat Postgres berjalan.
2. Jika berhenti, nyalakan; jika volume penuh, bereskan disk:
   ```bash
   df -h
   docker system df
   ```
3. Bila berjalan tapi koneksi ditolak, cek jumlah koneksi aktif:
   ```bash
   psql "$DATABASE_URL" -c "SELECT count(*) FROM pg_stat_activity;"
   ```
4. Setelah DB terjangkau, seluruh role reconnect otomatis via connection pool
   Prisma. Verifikasi:
   ```bash
   curl http://localhost:3000/readyz
   curl http://localhost:3001/readyz
   ```
5. Untuk jendela reminder yang terlewat selama outage, gunakan
   `POST /api/v1/reminders/:id/test` untuk mengantre ulang user kritikal.

### Redis tidak terjangkau

**Gejala**: `/readyz` menunjukkan `"redis":"error"`. Worker BullMQ pause. Job
baru tidak bisa di-enqueue. Throttle gagal.

**Langkah**:

1. Redis juga di luar compose ini — periksa stack storage / Coolify.
2. Redis memakai persistensi AOF (jika dari stack storage) — tunggu
   `Ready to accept connections` di log Redis sebelum lanjut.
3. Setelah Redis hidup, BullMQ reconnect otomatis; scheduler melanjutkan pada
   tick berikutnya (maks. 60 s). Verifikasi:
   ```bash
   redis-cli -u "$REDIS_URL" ping   # harus PONG
   curl http://localhost:3000/readyz
   ```
4. Job in-flight saat Redis mati bisa muncul lagi sebagai duplikat. Dedup
   job ID BullMQ (`initial|{phone}|{reminderId}|{date}`) + partial unique index
   `(phone, date, reminder_id)` untuk kirim awal (selain row `FAILED`) mencegah pesan ganda.

### Tingkat kegagalan delivery tinggi

**Gejala**: jumlah `FAILED` di `/api/v1/overview` > 5% dari `SENT`;
`handler_errors_total` naik.

**Langkah**:

1. Rekap alasan gagal:
   ```sql
   SELECT last_error, COUNT(*)
   FROM reminder_deliveries
   WHERE status = 'FAILED'
     AND created_at > NOW() - INTERVAL '2 hours'
   GROUP BY last_error
   ORDER BY COUNT(*) DESC
   LIMIT 10;
   ```
2. `WhatsApp not connected` → playbook **WhatsApp terputus**.
3. Error kirim Baileys (`not-authorized`, `rate-limit`) → akun bisa kena
   pembatasan. Turunkan `THROTTLE_MIN_MS`/`OUTBOUND_CONCURRENCY`, atau pause
   pengiriman untuk cooldown.
4. Error tulis DB → playbook **DB tidak terjangkau**.
5. Baris `FAILED` tidak di-retry otomatis. Untuk reminder kritikal, gunakan
   `POST /api/v1/reminders/:id/test` setelah akar masalah beres.

### Troubleshooting ringkas

| Gejala | Sebab umum | Penanganan |
| --- | --- | --- |
| Worker terus restart / tidak ready | QR belum dipindai, atau DB/Redis belum sehat | Cek `docker compose logs -f reminder-worker`; cek `/readyz` |
| QR tidak muncul di log | `BAILEYS_PRINT_QR_IN_TERMINAL` mati, atau sesi masih valid | Set `true`; atau buka QR dari dashboard (`GET /api/v1/wa/qr`) |
| Sesi hilang tiap deploy | `DATABASE_URL` berpindah antar deployment | Pastikan ketiga role (dan antar-deploy) memakai Postgres yang sama |
| Migrasi gagal saat startup | DB tidak terjangkau / skema bentrok | Jalankan manual: `docker compose exec reminder-scheduler bunx prisma migrate deploy`; dari luar container: `DATABASE_URL=... bunx prisma migrate deploy` |
| Port bentrok | Port host dipakai proses lain | Ubah mapping host di compose, mis. `"13000:3000"` |

### Eskalasi

| Severity | Kondisi | Responder pertama | Eskalasi ke |
| --- | --- | --- | --- |
| P1 — Critical | WhatsApp tak bisa link ulang; DB down > 15 menit | On-call operator | Team lead + pemilik akun bot |
| P2 — High | Antrean menumpuk > 30 menit; failure rate > 20% | On-call operator | Team lead |
| P3 — Medium | Tick scheduler lambat; kegagalan delivery isolat | On-call operator | — |
| P4 — Low | Satu user tidak menerima reminder | Anggota tim | — |

Kontak: **[izzudin609@gmail.com](mailto:izzudin609@gmail.com)**

### Pemulihan privasi CSV di git history

File `database_pegawai*.csv` (nama + nomor HP) pernah ter-commit dan kini
di-untrack. Karena clone lama tetap memuat datanya, riwayat harus ditulis
ulang. **Destruktif**: membatalkan semua clone existing; koordinasikan dengan
seluruh kolaborator dan jalankan saat window tenang.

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
5. Import data pegawai berikutnya tetap bisa dari file lokal:
   `bun run users:import -- /path/lokal/database_pegawai.csv` (path tidak boleh
   di-commit lagi; sudah ter-ignore).

Prosedur rewrite history di atas memerlukan keputusan operator eksplisit dan koordinasi seluruh clone; dokumentasi ini tidak mengizinkan agent menjalankannya.

## Recovery

### Pairing pertama kali

1. Pantau log worker: `docker compose logs -f reminder-worker` — QR tercetak
   saat `BAILEYS_PRINT_QR_IN_TERMINAL=true`.
2. WhatsApp di ponsel bot → **Linked Devices → Link a Device** → pindai.
   Log menampilkan `WhatsApp connection open` saat sukses.
3. Alternatif tanpa scan: set `BAILEYS_PAIRING_CODE=true` dan
   `BAILEYS_PAIRING_PHONE=628xxxxxxxxxx`, restart worker, lalu masukkan
   `pairingCode` dari log di **Linked Devices → Link with phone number**.
4. Alternatif ketiga: login sebagai admin di dashboard dan buka status WhatsApp
   — dashboard mengambil QR dari worker lewat `GET /api/v1/wa/qr` (admin-only;
   API key scope `read` sengaja tidak bisa mengambilnya).

QR kedaluwarsa → `docker compose restart reminder-worker` untuk memunculkan
yang baru.

### Di mana sesi disimpan

State auth Baileys tersimpan di **PostgreSQL**, tabel `whatsapp_auth_state`,
dibedakan oleh `BAILEYS_SESSION_ID` (default `default`). Konsekuensi praktis:

- Sesi bertahan melewati restart, rebuild, dan recreate container selama
  database-nya sama. Tidak ada volume yang harus dijaga untuk sesi.
- Volume compose `baileys_auth` (mount `/app/.baileys_auth`) adalah warisan
  versi lama; isinya tidak lagi dipakai. Aman dibiarkan; tidak perlu backup.
- `docker compose down -v` **tidak** lagi menghapus sesi WhatsApp.
- Satu akun WhatsApp hanya boleh dimiliki satu proses worker. Untuk setup
  multi-instance, beri `BAILEYS_SESSION_ID` berbeda per worker.

### Paksa login ulang (re-link)

Jalankan hanya saat sesi rusak, akun ganti, atau memang ingin logout —
prosedur ini menghapus sesi WhatsApp aktif:

```bash
docker compose stop reminder-worker
docker compose exec reminder-worker sh -c \
  'bunx prisma db execute --stdin' <<'SQL'
DELETE FROM whatsapp_auth_state WHERE session_id = 'default';
SQL
docker compose start reminder-worker
docker compose logs -f reminder-worker   # QR baru muncul
```

Sesi juga berakhir jika akun di-logout dari sisi ponsel (**Linked Devices →
Log out**); worker menerima event logout dan membersihkan state-nya sendiri,
lalu menampilkan QR baru.

Reset/re-link sesi merupakan tindakan operator; tidak dilakukan pada deploy normal. Bootstrap admin menggunakan script root. Setelah pemulihan, periksa auth/CSRF, role, readiness dan outbox/status sebelum mengaktifkan pengiriman.
