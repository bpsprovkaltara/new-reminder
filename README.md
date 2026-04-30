# New Reminder

Bot WhatsApp untuk reminder kegiatan internal pegawai berbasis Node.js + TypeScript menggunakan Baileys dan BullMQ.

## Fitur Utama

- Pengiriman reminder otomatis pagi/sore sesuai jadwal per user
- Konfirmasi absensi via quick reply (`1`, `2`, `3`, `4`)
- Sistem antrian outbound (BullMQ + Redis) dengan throttle per nomor
- Audit status pengiriman: `QUEUED`, `SENT`, `FAILED`, `SKIPPED`, `EXPIRED`
- Command user dan admin via WhatsApp (`#help`, `#status`, `#jadwal`, `#adduser`, `#broadcast`, dll.)
- Health check endpoint (`/livez`, `/readyz`, `/health`) dan Prometheus metrics (`/metrics`)
- Mode deployment terpisah: monolith, scheduler-only, worker-only
- Sinkronisasi hari libur otomatis
- Import massal data pegawai dari CSV

## Teknologi

| Paket | Kegunaan |
|-------|----------|
| `@whiskeysockets/baileys` | Koneksi WhatsApp |
| `@prisma/client` / `prisma` | ORM PostgreSQL |
| `bullmq` | Antrian job outbound |
| `ioredis` | Koneksi Redis |
| `pino` | Structured logging |
| `prom-client` | Prometheus metrics |
| `@sentry/node` | Error monitoring |
| `node-cron` (via scheduler) | Penjadwalan reminder |

## Prasyarat

- Node.js 20+
- PostgreSQL 14+
- Redis 7+

## Menjalankan Secara Lokal

### 1. Install dependency

```bash
npm install
```

### 2. Buat file environment

```bash
cp .env.example .env
```

### 3. Isi variabel wajib di `.env`

- `DATABASE_URL` — PostgreSQL connection string
- `REDIS_URL` — Redis URL (default: `redis://127.0.0.1:6379`)
- `PRIMARY_ADMIN` — Nomor WhatsApp admin utama (format `62xxx`)

### 4. Terapkan skema database

```bash
npx prisma migrate deploy
```

### 5. Jalankan aplikasi

```bash
npm run dev
```

Scan QR code yang muncul di terminal dengan WhatsApp untuk memulai sesi.

## Script NPM

| Script | Deskripsi |
|--------|-----------|
| `npm run dev` | Jalankan monolith dengan `tsx` (hot-reload) |
| `npm run start` | Alias start monolith |
| `npm run start:scheduler` | Jalankan hanya role scheduler |
| `npm run start:worker` | Jalankan hanya role worker (Baileys) |
| `npm run build` | Compile TypeScript ke `dist/` |
| `npm run lint` | Type-check tanpa emit (`tsc --noEmit`) |
| `npm run test` | Jalankan semua unit dan integration test |
| `npm run test:integration` | Jalankan hanya integration test |
| `npm run users:import -- <path-csv>` | Import massal user dari CSV |
| `npx prisma migrate deploy` | Terapkan migrasi DB |
| `npx prisma generate` | Regenerate Prisma client |

## Import Data Pegawai dari CSV

Format file CSV (tanpa header):

```
Nama Pegawai,081234567890
Nama Pegawai Lain,6281234567890
```

Jalankan:

```bash
npm run users:import -- database_pegawai.csv
```

Catatan:
- Nomor `08...` otomatis dinormalisasi ke `628...`
- Proses bersifat **upsert** (jika nomor sudah ada, nama diperbarui)
- Baris tidak valid ditampilkan sebagai daftar baris yang dilewati

## Environment Variables

Contoh lengkap ada di `.env.example`.

| Variabel | Wajib | Default | Keterangan |
|----------|-------|---------|------------|
| `NODE_ENV` | | `development` | Environment mode |
| `LOG_LEVEL` | | `info` | Level log Pino |
| `SERVICE_NAME` | | `reminder` | Nama service untuk log/metrics |
| `PORT` | | `3000` | Port HTTP health server |
| `HEALTH_BIND` | | `0.0.0.0` | Bind address health server |
| `HEALTH_TOKEN` | | — | Token auth endpoint health (produksi) |
| `DATABASE_URL` | **ya** | — | PostgreSQL connection string |
| `REDIS_URL` | **ya** | — | Redis URL untuk BullMQ |
| `REMINDER_ROLE` | | `all` | `all` \| `scheduler` \| `worker` |
| `PRIMARY_ADMIN` | **ya** | — | Nomor admin utama (format `62xxx`) |
| `BOT_PHONE` | | — | Nomor bot (opsional, untuk filter pesan) |
| `BAILEYS_AUTH_DIR` | | `.baileys_auth` | Direktori session WhatsApp |
| `BAILEYS_PRINT_QR_IN_TERMINAL` | | `true` | Tampilkan QR di terminal |
| `SEND_MESSAGE_MAX_RETRIES` | | `3` | Maks retry kirim pesan |
| `SEND_MESSAGE_RETRY_BASE_MS` | | `1000` | Base delay retry (ms) |
| `OUTBOUND_CONCURRENCY` | | `2` | Konkurensi worker BullMQ |
| `OUTBOUND_MIN_DELAY_MS` | | `250` | Delay minimum antar job (ms) |
| `OUTBOUND_JITTER_MS` | | `250` | Jitter delay job (ms) |
| `THROTTLE_PROFILE` | | `default` | `default` \| `trusted` |
| `THROTTLE_MIN_MS` | | `3000` | Throttle minimum per nomor (ms) |
| `THROTTLE_JITTER_MS` | | `2000` | Jitter throttle (ms) |
| `THROTTLE_MIN_MS_TRUSTED` | | `1000` | Throttle min profil trusted (ms) |
| `THROTTLE_JITTER_MS_TRUSTED` | | `500` | Jitter throttle trusted (ms) |
| `REMINDER_SLA_MINUTES` | | `15` | SLA expiry reminder (menit) |
| `ALERT_WEBHOOK_URL` | | — | URL webhook saat logout/disconnect kritis |
| `HEALTH_REPORT_HOUR` | | `6` | Jam laporan health harian |
| `HEALTH_REPORT_MINUTE` | | `0` | Menit laporan health harian |
| `HOLIDAY_SYNC_ENABLED` | | `true` | Aktifkan sinkronisasi hari libur |
| `HOLIDAY_SYNC_HOUR` | | `3` | Jam sinkronisasi hari libur |
| `HOLIDAY_SYNC_MINUTE` | | `0` | Menit sinkronisasi hari libur |

## Docker Deployment

Lihat panduan lengkap di [`docs/docker-deployment.md`](docs/docker-deployment.md).

```bash
cp .env.example .env
# Edit .env: isi DATABASE_URL, REDIS_URL, PRIMARY_ADMIN
docker compose up -d --build
```

Stack Docker Compose terdiri dari:
- `postgres` — PostgreSQL database
- `redis` — Redis untuk BullMQ
- `reminder-scheduler` — Role scheduler (enqueue + HTTP)
- `reminder-worker` — Role worker (Baileys + konsumer antrian)

## Endpoint HTTP

| Endpoint | Auth | Keterangan |
|----------|------|------------|
| `GET /livez` | — | Liveness check (proses hidup) |
| `GET /readyz` | — | Readiness check (DB + Redis + WhatsApp) |
| `GET /health` | Token opsional | Status ringkasan (kompatibel monitoring lama) |
| `GET /metrics` | — | Metrik Prometheus |

## Menjalankan Scheduler dan Worker Terpisah (Lokal)

```bash
# Terminal 1
npm run start:scheduler

# Terminal 2
npm run start:worker
```

Keduanya membutuhkan PostgreSQL dan Redis yang sama.

## Catatan Operasional

- Throttle antar pesan ke nomor yang sama memakai Redis — aman untuk multi-instance worker
- Saat koneksi WhatsApp `close`, worker BullMQ outbound di-pause; setelah `open` kembali, worker di-resume
- Session WhatsApp disimpan di direktori/volume auth — di Docker hanya pada service worker
- Endpoint `/readyz` dan `/health` pada worker sementara `503` saat WhatsApp belum siap
- Jangan commit kredensial atau secret ke repository
