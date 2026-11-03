# new-reminder — Bot Pengingat Absensi WhatsApp

Bot pengingat absensi WhatsApp untuk pegawai BPS, lengkap dengan dashboard
operasi. Sistem mengirim pengingat terjadwal pagi dan siang, mencatat konfirmasi
kehadiran lewat balasan cepat, menyediakan REST API, dan berjalan sebagai
layanan multi-peran yang dapat diskalakan horizontal.

## Fitur

- **Pengingat terjadwal** pagi dan siang per pegawai, mengikuti hari kerja,
  hari libur, dan cuti.
- **Konfirmasi kehadiran** lewat balasan cepat WhatsApp (`1`, `2`, `3`, `4`).
- **Antrean job BullMQ** dengan throttle per nomor berbasis Redis.
- **Jejak audit pengiriman**: `QUEUED → SENT / FAILED / SKIPPED / EXPIRED`.
- **Rangkaian follow-up Fibonacci** — 5, 8, 13, 21, 34 … menit setelah kiriman
  pertama.
- **REST API** (Fastify) dan dashboard TanStack Start.
- **Tim kerja** — kelompokkan pegawai secara M:N; pengingat dapat menyasar
  `all_active`, satu tim, atau daftar nomor kustom.
- **API notifikasi ad-hoc** untuk aplikasi lain, dengan idempotensi, SLA, dan
  callback webhook bertanda tangan HMAC.
- **Rekonsiliasi ack 463** — nomor yang menolak pesan diblokir sementara,
  notifikasi yang telanjur `SENT` dikoreksi menjadi `FAILED`.
- **Endpoint kesehatan** (`/livez`, `/readyz`, `/health`) dan metrik Prometheus
  (`/metrics`).
- **Empat peran deployment**: monolit, scheduler saja, worker saja, web saja.
- **Sinkronisasi hari libur nasional** otomatis dari API publik.
- **Impor pegawai massal** dari CSV.

## Teknologi

| Paket | Kegunaan |
|---|---|
| `fastify` ^5.8.5 | Framework HTTP |
| `@tanstack/react-start` | Dashboard (file routes + Vite), dibangun sebagai SPA statis |
| `@whiskeysockets/baileys` ^7.0.0-rc.9 | Protokol WhatsApp Web |
| `prisma` / `@prisma/client` ^6.19.0 | ORM PostgreSQL |
| `bullmq` ^5.34.5 | Antrean job berbasis Redis |
| `ioredis` ^5.4.2 | Klien Redis |
| `@fastify/cookie`, `@fastify/rate-limit`, `@fastify/static` | Cookie, rate limit, aset SPA |
| `jsonwebtoken` ^9.0.3 + `argon2` ^0.44.0 | Autentikasi admin |
| `pino` ^10.3.1 | Logging terstruktur |
| `prom-client` ^15.1.3 | Metrik Prometheus |
| `@sentry/node` ^10.50.0 | Pelacakan error (opsional) |
| `typescript` ^5.8.3 | Kompilasi |

**Runtime:** Bun 1.3.14 · monorepo Bun workspaces (`workspaces` di `package.json`) · Node.js 22 untuk runner test.

### Struktur workspace

| Lokasi | Paket | Tanggung jawab |
|---|---|---|
| `apps/api` | `api` | Fastify, Prisma, BullMQ, Baileys |
| `apps/web` | `web` | TanStack Start + React + Vite |
| `packages/shared` | `@new-reminder/shared` | Konstanta bersama |

Kode domain API berada di `apps/api/src/domain/`. Path root `src` adalah
**symlink** ke direktori itu demi kompatibilitas path lama — jangan membuat pohon
implementasi kedua di sana dan jangan mengganti symlink dengan direktori
sungguhan. Gunakan path kanonis `apps/api/src/domain/...` untuk berkas dan
dokumentasi baru. Entry point proses adalah `apps/api/src/main.ts`.

### Peran deployment

`REMINDER_ROLE` dibaca di `apps/api/src/domain/config/env.ts`, lalu `main.ts`
menentukan komponen yang dinyalakan:

| Peran | Komponen |
|---|---|
| `all` | Fastify/dashboard + scheduler + Baileys + seluruh worker |
| `scheduler` | Scheduler dan HTTP health saja; tanpa koneksi Baileys |
| `worker` | Baileys, worker reminder, worker notifikasi, worker webhook |
| `web` | REST Fastify + dashboard statis; tanpa scheduler dan tanpa Baileys |

Semua peran terhubung ke PostgreSQL dan Redis. Satu akun WhatsApp **tidak boleh**
dimiliki lebih dari satu proses worker sekaligus. State autentikasi Baileys
tersimpan lewat Prisma dan dibedakan oleh `BAILEYS_SESSION_ID`.

### Alur pengingat

1. Scheduler memeriksa slot waktu, hari kerja, libur, cuti, pengguna aktif, dan
   definisi pengingat.
2. Scheduler membuat `ReminderDelivery` berstatus `QUEUED`, lalu memasukkan job
   awal dan follow-up ke antrean BullMQ `reminder-outbound`.
3. Worker memeriksa batas SLA, status WhatsApp, penyelesaian/cuti, dan
   suppression ack 463 sebelum mengirim.
4. Throttle Redis memberi jarak per nomor; gate outbound Baileys mengatur laju
   global.
5. Baileys mengirim pesan; PostgreSQL diperbarui ke `SENT`, `FAILED`, `SKIPPED`,
   atau `EXPIRED`.
6. Balasan masuk diproses controller WhatsApp, dicatat, menghentikan follow-up
   terkait, dan dapat membuka blokir reach-out.

Job yang melewati `REMINDER_SLA_MINUTES` atau `NOTIFY_SLA_MINUTES` berakhir
`EXPIRED` — tidak dikirim terlambat.

Sumber versi ter-resolve adalah `bun.lock`. Fastify 5.11.0, Prisma 6.19.3, BullMQ 5.81.3, Baileys 7.0.0-rc14, React 19.2.8 dan Vite 8.2.0. Nilai bertanda `^` pada tabel adalah constraints manifest.

## Mulai cepat

### Prasyarat

- Bun 1.3.14 (`packageManager`; pnpm/npm ditolak `preinstall`)
- Node.js 22 (`.nvmrc`) untuk test
- PostgreSQL 16+
- Redis 7+
- `GITHUB_TOKEN` dengan akses GitHub Packages — `.npmrc` mengambil paket
  `@bpsprovkaltara` dari sana.

```bash
# 1. Pasang dependency
bun install

# 2. Siapkan environment
cp .env.example .env
```

Isi variabel wajib di `.env`:

```env
DATABASE_URL=postgresql://user:pass@localhost:5432/reminder
REDIS_URL=redis://127.0.0.1:6379
PRIMARY_ADMIN=62812xxxxxxxx
```

```bash
# 3. Terapkan skema database
bunx prisma migrate deploy

# 4. Jalankan mode monolit
bun run dev
```

Pindai kode QR yang tercetak di terminal dengan WhatsApp untuk memulai sesi. Bot
siap ketika log menampilkan `WhatsApp connection open`.

### Dashboard (peran web)

```bash
# Buat satu secret JWT access; refresh berupa token acak yang di-hash
openssl rand -base64 48
```

```env
WEB_JWT_ACCESS_SECRET=<secret-access>
```

```bash
# Buat akun admin pertama
bun run web:bootstrap-admin -- admin@example.com 'StrongPassword123!'

# Build API + dashboard
bun run build

# Dev: API Fastify (port 3000) + UI TanStack Start (port 5173, mem-proxy /api)
bun run dev:stack
# Buka http://localhost:5173
```

### Docker Compose

PostgreSQL dan Redis harus sudah tersedia di luar compose. Isi URL layanan tersebut di `.env`; compose repo ini menjalankan tiga role aplikasi.

```bash
cp .env.example .env
# Isi DATABASE_URL, REDIS_URL, PRIMARY_ADMIN,
# WEB_JWT_ACCESS_SECRET
docker compose up -d --build
```

| Layanan | Port host | Keterangan |
|---|---|---|
| `reminder-scheduler` | 3000 | Enqueue job + health |
| `reminder-worker` | 3001 | Baileys + konsumen antrean |
| `reminder-web` | 3002 | REST Fastify + SPA |

Panduan lengkap — prosedur pindai QR, penyimpanan sesi WhatsApp di Postgres,
dan penanganan insiden — ada di [`docs/operations.md`](docs/operations.md).

Deploy **Coolify** memakai satu aplikasi dengan buildpack Dockerfile (role `all`)
dan Postgres/Redis sebagai resource terpisah; lihat
[`docs/operations.md`](docs/operations.md#coolify-buildpack-dockerfile-satu-aplikasi).

### API notifikasi WhatsApp

Aplikasi lain dapat mengirim notifikasi teks sekali jalan ke **pengguna
terdaftar** lewat REST API peran web, memakai sesi WhatsApp yang sama dengan
pengingat terjadwal (worker harus terhubung).

Buat API key di dashboard (Pengaturan → API keys) dengan scope `write`, lalu:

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

Cek status:

```bash
curl -sS http://localhost:3000/api/v1/notifications/<id> \
  -H "Authorization: Bearer nrk_..."
```

Saat pengiriman selesai (`SENT`, `FAILED`, atau `EXPIRED`), worker mengirim POST
JSON ke `callbackUrl` dengan header `X-Signature: sha256=<hmac>`, di mana HMAC
adalah `sha256(NOTIFY_WEBHOOK_SECRET, rawBody)`. **Verifikasi tanda tangan itu di
sisi Anda sebelum memercayai payload.**

Pedoman lengkap untuk tim integrasi:
[`docs/notification-integration-guide.md`](docs/notification-integration-guide.md).

### Perintah

Jalankan dari root repositori dengan Node 22 (lihat `.nvmrc`).

| Perintah | Kegunaan |
|---|---|
| `bun run dev` | Monolit (`REMINDER_ROLE=all`, mode watch) |
| `bun run dev:api` | API peran web, mode watch |
| `bun run dev:web` | UI TanStack Start (mem-proxy `/api` ke API) |
| `bun run dev:stack` | API + UI bersamaan |
| `bun run start` | Monolit produksi |
| `bun run start:scheduler` | Peran scheduler |
| `bun run start:worker` | Peran worker (Baileys + antrean) |
| `bun run start:web` | Peran web (REST + melayani build SPA) |
| `bun run build` | Build `apps/api` lalu `apps/web` |
| `bun run build:api` / `build:web` | Build satu workspace |
| `bun run lint` | Type-check API |
| `bun run check` | Gate sebelum PR: typecheck API+web, lint web, test web, dan seluruh test root (dijalankan CI dengan Postgres/Redis) |
| `bun run test` | Node test runner untuk `test/`, `test/unit/`, `test/integration/` |
| `bun run test:integration` | Hanya uji integrasi |
| `bun run test:e2e` | Playwright: smoke dashboard di Chromium headless ([testing](docs/testing.md#e2e)) |
| `bun run users:import -- <csv>` | Impor pegawai massal dari CSV |
| `bun run web:bootstrap-admin -- <email> '<password>'` | Buat admin pertama (email dan sandi wajib) |
| `bun run db:seed` | Akun uji `admin@test.local` / `Test1234!` ke DB lokal ([testing](docs/testing.md)) |
| `bun run prisma:generate` | Regenerasi Prisma client |
| `bun run prisma:migrate` | Terapkan migrasi tertunda |

Workspace web punya perintahnya sendiri: `bun run --cwd apps/web typecheck`,
`bun run --cwd apps/web lint`, `bun run --cwd apps/web test`, `bun run --cwd apps/web test:coverage`.

### Impor pegawai dari CSV

Format berkas, tanpa baris header:

```text
Budi Santoso,081234567890
Siti Rahayu,6281298765432
```

```bash
bun run users:import -- employees.csv
```

Nomor berawalan `08` dinormalisasi otomatis menjadi `628`. Operasi ini bersifat
upsert — nomor yang sudah ada akan diperbarui namanya.

### Variabel lingkungan

`.env.example` adalah inventaris konfigurasi; default dan validasinya ada di
`apps/api/src/domain/config/env.ts`.

#### Umum

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `NODE_ENV` | | `development` | `development` atau `production` |
| `LOG_LEVEL` | | `info` | Level log Pino |
| `SERVICE_NAME` | | `reminder` | Label di log dan metrik |
| `PORT` | | `3000` | Port server HTTP/health |
| `HEALTH_BIND` | | `0.0.0.0` | Alamat bind |
| `HEALTH_TOKEN` | | — | Bearer token untuk endpoint `/health` |
| `DATABASE_URL` | **ya** | — | Koneksi PostgreSQL |
| `REDIS_URL` | **ya** | — | URL Redis untuk BullMQ dan throttle |
| `REMINDER_ROLE` | | `all` | `all` \| `scheduler` \| `worker` \| `web` |
| `PRIMARY_ADMIN` | **ya** | — | Nomor WhatsApp admin, format `62xxx` |
| `ALERT_WEBHOOK_URL` | | — | Webhook untuk alert kritis saat WhatsApp terputus |

#### WhatsApp / Baileys

| Variabel | Default | Keterangan |
|---|---|---|
| `BOT_PHONE` | — | Nomor bot sendiri, untuk menyaring pesan dari diri sendiri |
| `BAILEYS_SESSION_ID` | `default` | Identitas sesi untuk state auth di tabel `whatsapp_auth_state`; ubah untuk setup multi-instance |
| `BAILEYS_AUTH_DIR` | `.baileys_auth` | Legacy — dipertahankan demi kompatibilitas, bukan lagi sumber state auth |
| `BAILEYS_PRINT_QR_IN_TERMINAL` | `true` | Cetak QR di terminal saat start |
| `BAILEYS_PAIRING_CODE` | `false` | Pakai pairing code alih-alih QR bila belum ada sesi |
| `BAILEYS_PAIRING_PHONE` | — | Nomor bot untuk pairing code; fallback ke `BOT_PHONE` |

#### Throttle dan pengiriman

| Variabel | Default | Keterangan |
|---|---|---|
| `THROTTLE_PROFILE` | `default` | `default` \| `trusted` |
| `THROTTLE_MIN_MS` | `3000` | Jeda minimum antar pesan ke nomor sama (ms) |
| `THROTTLE_JITTER_MS` | `2000` | Jitter acak tambahan (ms) |
| `THROTTLE_MIN_MS_TRUSTED` | `1000` | Jeda minimum untuk profil trusted (ms) |
| `THROTTLE_JITTER_MS_TRUSTED` | `500` | Jitter profil trusted (ms) |
| `OUTBOUND_CONCURRENCY` | `2` | Konkurensi worker BullMQ |
| `OUTBOUND_MIN_DELAY_MS` | `250` | Jeda minimum antar pemrosesan job (ms) |
| `OUTBOUND_JITTER_MS` | `250` | Jitter pemrosesan job (ms) |
| `SEND_MESSAGE_MAX_RETRIES` | `3` | Maksimum percobaan kirim per pesan |
| `SEND_MESSAGE_RETRY_BASE_MS` | `1000` | Basis backoff percobaan kirim (ms) |
| `REMINDER_SLA_MINUTES` | `15` | Job kedaluwarsa bila tak terkirim dalam jendela ini |
| `REACHOUT_BLOCK_TTL_MS` | `86400000` | Durasi blokir nomor yang mengembalikan ack error 463; dicabut otomatis saat nomor itu mengirim pesan masuk (default 24 jam) |

#### Notifikasi dan webhook

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `NOTIFY_SLA_MINUTES` | | `15` | SLA job notifikasi (menit) |
| `NOTIFY_WEBHOOK_SECRET` | **ya** bila memakai webhook | — | Secret HMAC untuk `X-Signature` |
| `NOTIFY_WEBHOOK_MAX_ATTEMPTS` | | `5` | Maksimum percobaan kirim webhook |
| `NOTIFY_MESSAGE_MAX_LENGTH` | | `4096` | Panjang maksimum pesan notifikasi |
| `NOTIFY_DEFAULT_CALLBACK_URL` | | — | Webhook default bila pemanggil tidak mengirim `callbackUrl` |
| `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS` | | `false` | Izinkan callback ke host privat/loopback/link-local. **Biarkan `false`** — ini SSRF guard; setel `true` hanya untuk host callback internal yang disengaja |

#### Laporan dan hari libur

| Variabel | Default | Keterangan |
|---|---|---|
| `HEALTH_REPORT_HOUR` / `HEALTH_REPORT_MINUTE` | `6` / `0` | Waktu laporan kesehatan harian via WhatsApp |
| `HOLIDAY_SYNC_ENABLED` | `true` | Aktifkan sinkronisasi hari libur otomatis |
| `HOLIDAY_SYNC_HOUR` / `HOLIDAY_SYNC_MINUTE` | `3` / `0` | Waktu menjalankan sinkronisasi |
| `HOLIDAY_API_URL` | `https://libur.deno.dev/api` | Base URL API hari libur nasional |
| `HOLIDAY_API_TIMEOUT_MS` | `10000` | Timeout per request (ms) |
| `HOLIDAY_API_RETRY_MAX` | `3` | Maksimum retry pada 5xx/429/gangguan jaringan |
| `HOLIDAY_API_RETRY_BASE_MS` | `500` | Basis backoff eksponensial (ms) |
| `HOLIDAY_SYNC_REQUIRE_ALL_YEARS` | `true` | Commit hanya bila semua tahun target berhasil diambil |
| `HOLIDAY_SYNC_MAX_AGE_HOURS` | `26` | Jalankan sinkronisasi saat start bila sukses terakhir lebih lama dari ini |

#### Dashboard web

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `WEB_JWT_ACCESS_SECRET` | **ya** (peran web) | — | Secret JWT access; ≥32 karakter di produksi |
| `WEB_ACCESS_TOKEN_TTL_SECONDS` | | `900` | TTL access token (15 menit) |
| `WEB_REFRESH_TOKEN_TTL_SECONDS` | | `604800` | TTL refresh token (7 hari) |
| `WEB_DASHBOARD_STATIC_DIR` | | `apps/web/.output/public` | Path absolut SPA hasil build |
| `WEB_COOKIE_SECURE` | | ikut `NODE_ENV` | Otomatis `true` saat NODE_ENV=production (HTTPS) |
| `WEB_TRUST_PROXY` | | `loopback,uniquelocal` | Alamat reverse proxy (IP/CIDR, dipisah koma) yang dipercaya untuk IP klien (rate limit); `true` = default, `false` bila diekspos langsung. Hop count ditolak: klien yang menembak origin langsung bisa memalsukan `X-Forwarded-For` |
| `WEB_LOGIN_RATE_MAX` | | `20` | Maksimum percobaan login per IP per jendela |
| `WEB_LOGIN_RATE_TIME_WINDOW_MS` | | `60000` | Jendela rate limit login (ms) |
| `SENTRY_DSN_WEB` | | — | DSN Sentry untuk proses peran web |

### Perintah WhatsApp

#### Pengguna

| Perintah | Keterangan |
|---|---|
| `#help` | Tampilkan perintah yang tersedia |
| `#status` | Status kehadiran saat ini |
| `#jadwal` | Jadwal pengingat Anda |
| `#nama` | Nama terdaftar |
| `#hari` | Hari kerja yang dikonfigurasi |
| `#setwaktu` | Atur waktu pengingat kustom |
| `#maxpengingat` | Atur jumlah maksimum follow-up |
| `#pause` | Jeda pengingat sementara |

#### Admin

| Perintah | Keterangan |
|---|---|
| `#users` | Daftar pengguna terdaftar |
| `#adduser` / `#removeuser` | Tambah atau hapus pengguna |
| `#broadcast` | Kirim pesan ke semua pengguna aktif |
| `#setdefault` | Atur waktu pengingat default |
| `#statuspegawai` | Lihat status kehadiran pegawai |
| `#libur` | Kelola hari libur |
| `#syncholiday` | Paksa sinkronisasi hari libur nasional |
| `#test` | Kirim pesan uji |
| `#reminderlist` | Daftar definisi pengingat |
| `#reminderadd` / `#reminderedit` | Tambah atau ubah definisi pengingat |
| `#reminderon` / `#reminderoff` | Aktifkan atau nonaktifkan pengingat |
| `#remindertest` | Kirim pengingat uji |

#### Kode balasan cepat

| Kode | Arti |
|---|---|
| `1` | Kehadiran pagi dikonfirmasi |
| `2` | Kehadiran siang dikonfirmasi |
| `3` | Opsi respons 3 |
| `4` | Opsi respons 4 |

### Endpoint kesehatan

| Endpoint | Auth | Keterangan |
|---|---|---|
| `GET /livez` | — | Liveness probe, mengembalikan `{status:"live",role}` |
| `GET /readyz` | — | Readiness probe: cek DB, Redis, WhatsApp (hanya peran worker/all) |
| `GET /health` | Opsional `HEALTH_TOKEN` | Detail lengkap termasuk state scheduler |
| `GET /metrics` | — | Metrik format teks Prometheus |

### Struktur direktori

```text
apps/
├── api/
│   ├── src/main.ts             # Entry point proses
│   └── src/domain/             # Kode domain (root `src` adalah symlink ke sini)
│       ├── config/             # Variabel env, konstanta domain, helper waktu
│       ├── db/                 # Facade query + tipe domain
│       ├── infra/              # Prisma, Redis, throttle outbound
│       ├── adapters/messaging/ # MessagingPort + implementasi Baileys
│       ├── interfaces/whatsapp/# Tipe pesan masuk + router perintah
│       ├── modules/            # Lifecycle Baileys, cron scheduler, event emitter
│       ├── queues/             # Antrean dan worker BullMQ
│       ├── worker/             # Proses worker
│       ├── repositories/       # Satu berkas per model Prisma
│       ├── services/           # Eligibility, follow-up, balasan cepat
│       ├── web/                # Server Fastify + helper auth
│       └── scripts/            # import-users.ts, bootstrap-web-admin.ts
└── web/                        # TanStack Start + React + Vite
    └── src/routes/             # Rute file-based; routeTree.gen.ts hasil generator
packages/shared/                # Konstanta bersama
prisma/schema.prisma            # Skema database lengkap
test/                           # Uji unit + integrasi (Node test runner)
docs/                           # Arsitektur, API, deployment, runbook, ADR
```

## Deployment

Deploy pemilik: satu aplikasi Coolify (buildpack Dockerfile, role `all`). Alternatif self-host: compose menjalankan scheduler/worker/web dengan PostgreSQL dan Redis eksternal. Prosedur pairing, build secrets, backup, monitoring dan rollback ada di [operasional](docs/operations.md).

## Kontribusi

Ringkasnya (konvensi lengkap dan Definition of Done: `AGENTS.md`):

- Terapkan perubahan sekecil mungkin; jangan melakukan cleanup atau refactor di
  luar permintaan.
- Untuk bug, tulis reproduksi yang gagal lebih dulu bila memungkinkan, lalu
  perbaikan minimum, lalu jalankan uji terfokus.
- Akses database lewat Prisma dan repository yang sudah ada. Perubahan skema
  butuh migrasi baru — jangan mengedit migrasi yang sudah diterapkan.
- PostgreSQL menyimpan state bisnis penting; Redis hanya untuk antrean dan
  koordinasi yang memang dirancang dapat dipulihkan. Jangan memindahkan state
  penting ke `Map` atau timer proses.
- Pertahankan idempotency key, job ID BullMQ, transaksi/claim, dan transisi
  status yang mencegah pengiriman ganda.
- Pertahankan pemisahan peran: kode `web` tidak boleh diam-diam memulai
  Baileys atau scheduler.
- Route baru mengikuti prefiks `/api/v1`, auth hook, validasi schema, format
  error, rate limit, dan audit untuk mutasi administratif.
- Selaraskan `.env.example`, dokumentasi API, dan changelog bila kontrak berubah.

### Pengujian

Root/API dan workspace web memakai runner berbeda — jangan menukar opsinya.
`bun run test` menjalankan Vitest di Bun untuk API (project `unit` dan `integration`), lalu
uji `apps/web/src/**/*.test.{ts,tsx}` lewat Vitest/jsdom. Rincian di [testing](docs/testing.md).

| Perubahan | Pemeriksaan minimum |
|---|---|
| Domain/API umum | `bun run --cwd apps/api lint` lalu uji terkait |
| Unit root/API | `bun run test:unit` |
| Seluruh suite | `bun run test` |
| Coverage | `bun run test:coverage` |
| Integrasi Prisma/Fastify | `bun run test:integration` dengan `TEST_DATABASE_URL` ([testing](docs/testing.md)) |
| Web React/TanStack | `bun run --cwd apps/web typecheck`, `bun run --cwd apps/web lint`, `bun run --cwd apps/web test` |
| Coverage web | `bun run --cwd apps/web test:coverage` |
| Build API / dashboard | `bun run --cwd apps/api build` / `bun run --cwd apps/web build` |
| Dokumentasi saja | Periksa link, path, dan perintah yang disentuh; `git diff --check` |

Target ≥80% coverage untuk kode baru atau berubah. Konfigurasi Vitest saat ini
hanya menegakkan threshold 80% pada berkas yang terdaftar di
`apps/web/vitest.config.ts` — root **tidak** punya gate coverage global, jadi
jangan mengklaimnya.

Jangan menjalankan layanan, migrasi, atau uji integrasi terhadap data produksi.

### Lisensi

Privat — penggunaan internal BPS Provinsi Kalimantan Utara. Tidak ada lisensi
publik yang diberikan.

## Keamanan

- REST aplikasi berada di bawah `/api/v1`; health dan observability di `/livez`,
  `/readyz`, `/health`, `/metrics`.
- Dashboard admin memakai cookie JWT access/refresh. Mutasi dengan cookie admin
  wajib melewati CSRF double-submit. Refresh token berotasi dan disimpan sebagai
  hash.
- Integrasi server-to-server memakai API key lewat bearer atau `X-Api-Key`,
  menghormati scope `read`/`write`. API key bukan cookie; jangan menonaktifkan
  auth hook route.
- Webhook status ditandatangani HMAC-SHA256 atas raw JSON body memakai
  `NOTIFY_WEBHOOK_SECRET`. Perubahan serialisasi body atau header `X-Signature`
  adalah perubahan kontrak.
- URL callback harus melewati SSRF guard **dua kali** — saat request diterima dan
  saat worker mengirim. Tolak userinfo, protokol selain HTTP(S), redirect
  otomatis, loopback, IP privat/link-local/metadata, dan hasil DNS yang
  diblokir.
- Rate limit global dan rate limit login memakai Redis; pesan WhatsApp masuk
  dibatasi per nomor. Jangan menggantinya dengan state proses lokal.
- Validasi seluruh input di trust boundary. Gunakan query Prisma — jangan
  merangkai SQL dari input.
- Jangan mencatat isi pesan WhatsApp, token, password, cookie, API key, pairing
  code, atau PII yang tidak diperlukan.
- Jangan hardcode atau commit secret, `.env`, kredensial, maupun sesi.

Pelaporan kerentanan: email maintainer **izzudin609@gmail.com** — jangan
dibuka sebagai issue publik.

## Dokumentasi

- [PRODUCT.md](PRODUCT.md) — pengguna, tujuan dan batasan produk.
- [DESIGN.md](DESIGN.md) — sistem visual dashboard.
- [Arsitektur](docs/architecture.md), [API](docs/api.md), [database](docs/database.md).
- [Operasional](docs/operations.md) dan [pengembangan](docs/development.md).
- [Migrasi](docs/migrations.md) dan [integrasi notifikasi](docs/notification-integration-guide.md).
- [Keputusan arsitektur](docs/adr/0001-record-architecture-decisions.md).
- Paket: [API](apps/api/README.md), [web](apps/web/README.md), [shared](packages/shared/README.md).
- [AGENTS.md](AGENTS.md) — aturan agent.

### Proyek terkait

- [Suaraku](../suaraku) — konsumen API notifikasi WhatsApp.
