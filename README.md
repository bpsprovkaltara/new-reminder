# New Reminder

Aplikasi WhatsApp reminder kegiatan internal berbasis Node.js + TypeScript menggunakan Baileys.

## Fitur Utama

- Pengiriman reminder otomatis sesuai jadwal
- Konfirmasi reminder via quick reply WhatsApp (`1`, `2`, `3`, `4`)
- Command user dan admin (`#help`, `#status`, `#jadwal`, `#adduser`, `#broadcast`, dll)
- Health check endpoint (`/health`) dan Prometheus metrics (`/metrics`)
- Dukungan deployment Docker dengan PostgreSQL eksternal

## Teknologi

- Node.js (TypeScript, CommonJS)
- Baileys (`@whiskeysockets/baileys`)
- PostgreSQL (`pg`)
- Scheduler (`node-cron`)
- Logging (`pino`)
- Metrics (`prom-client`)

## Menjalankan Secara Lokal

1. Install dependency:

```bash
npm install
```

1. Buat file environment:

```bash
cp .env.example .env
```

1. Isi variabel penting di `.env`:
  - `DATABASE_URL`
  - `PRIMARY_ADMIN`
  - `BOT_PHONE` (opsional)
2. Jalankan mode development:

```bash
npm run dev
```

## Script NPM

- `npm run dev` - jalankan aplikasi dengan `tsx`
- `npm run start` - alias start aplikasi
- `npm run build` - compile TypeScript
- `npm run lint` - type-check (`tsc --noEmit`)
- `npm run test` - jalankan unit/integration test berbasis Node test runner

## Environment Variables (Ringkas)

Contoh lengkap ada di `.env.example` dan `.env.docker.example`.

- `NODE_ENV`, `LOG_LEVEL`
- `PORT`, `HEALTH_BIND`, `HEALTH_TOKEN`
- `DATABASE_URL`
- `PRIMARY_ADMIN`, `BOT_PHONE`
- `BAILEYS_AUTH_DIR`, `BAILEYS_PRINT_QR_IN_TERMINAL`
- `SEND_MESSAGE_MAX_RETRIES`, `SEND_MESSAGE_RETRY_BASE_MS`
- `OUTBOUND_CONCURRENCY`, `OUTBOUND_MIN_DELAY_MS`, `OUTBOUND_JITTER_MS`
- `HEALTH_REPORT_HOUR`, `HEALTH_REPORT_MINUTE`
- `HOLIDAY_SYNC_ENABLED`, `HOLIDAY_SYNC_HOUR`, `HOLIDAY_SYNC_MINUTE`

## Docker Deployment

Lihat panduan lengkap di `docs/docker-deployment.md`.

Langkah singkat:

```bash
cp .env.docker.example .env.docker
docker compose up -d --build
```

## Endpoint

- `GET /health` - status aplikasi dan koneksi WhatsApp
- `GET /metrics` - metrik Prometheus

## Catatan Operasional

- Session WhatsApp disimpan pada direktori/volume auth agar tidak perlu scan ulang tiap restart
- Endpoint `/health` dapat sementara `503` saat WhatsApp belum siap atau sedang reconnect
- Jangan commit kredensial atau secret ke repository

