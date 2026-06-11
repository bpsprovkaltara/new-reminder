# Changelog

All notable changes to this project are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

### Added

- **WhatsApp Notification API (WaaS)** — sistem kini berfungsi sebagai *WhatsApp-as-a-service* yang dapat diakses aplikasi eksternal via API key untuk mengirim notifikasi ad-hoc kapan saja.
  - **Endpoint baru** (`REMINDER_ROLE=web`):
    - `POST /api/v1/notifications` — kirim 1 s/d 100 notifikasi WhatsApp sekaligus; penerima diidentifikasi via `externalId` yang dipetakan ke nomor pegawai di DB. Jika ID tidak ditemukan, respons `404 unknown_recipient` dikembalikan tanpa mengirim sebagian.
    - `GET /api/v1/notifications` — daftar notifikasi dengan filter `status`, `phone`, `dateFrom`, `dateTo`, `apiKeyId`, cursor pagination.
    - `GET /api/v1/notifications/:id` — status pengiriman satu notifikasi.
    - `POST /api/v1/notifications/:id/webhook/retry` — trigger ulang webhook callback yang gagal.
  - **Scope baru `notify:send`** — API key dengan scope ini hanya bisa mengakses endpoint notifikasi (tidak bisa kelola reminder, user, atau tim). Key dengan `write` atau `*` tetap dapat mengakses semua endpoint.
  - **Webhook callback** — saat notifikasi SENT/FAILED, sistem POST ke `webhookUrl` yang diberikan. Payload di-sign dengan `X-Signature: sha256=<hmac>` (secret per-notifikasi atau fallback `WEBHOOK_SECRET`). Retry otomatis hingga `WEBHOOK_MAX_RETRIES` kali dengan eksponensial backoff via antrian BullMQ `webhook-outbound`.
  - **Rate limiting per API key** — sliding window Redis (sorted set), default 60 req/60 detik, dapat dikonfigurasi per key via field `rateLimitMax`. Respons `429` jika melebihi batas.
  - **`lastUsedAt` tracking** — setiap verifikasi API key yang berhasil memperbarui `last_used_at` secara async (fire-and-forget) untuk deteksi key yang bocor/tidak aktif.
  - **`externalId` di tabel `users`** — field baru `external_id` (unique, nullable) untuk pemetaan ID eksternal ke nomor telepon. Set via `PATCH /api/v1/users/:phone` dengan `{ "externalId": "emp-001" }`.
  - **Antrian `notification-outbound`** (BullMQ, worker role): memproses job pengiriman notifikasi via Baileys dengan throttle per-nomor yang sama dengan antrian reminder.
  - **Antrian `webhook-outbound`** (BullMQ, web role): mengirim HTTP callback ke URL eksternal dengan retry eksponensial tanpa memerlukan koneksi WhatsApp.
  - **Migration DB** `prisma/migrations/20260611000000_notification_api`: tabel `notifications`, enum `NotificationStatus`/`WebhookStatus`, kolom `external_id` di `users`, kolom `last_used_at`/`rate_limit_max` di `api_keys`.
  - **Env baru**: `API_KEY_RATE_WINDOW_MS`, `API_KEY_RATE_MAX`, `WEBHOOK_SECRET`, `WEBHOOK_MAX_RETRIES`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_TIMEOUT_MS`.

### Changed

- **`docker-compose.yml`** — hapus Postgres/Redis lokal; app services join `storage_internal` dan memakai shared `postgres` + `redis` dari repo `infrastructure`. `DATABASE_URL` / `REDIS_URL` dari `.env` (lihat `.env.docker.example`).
- **Dokumentasi session WhatsApp** — README, deployment, Docker/Coolify, runbook, development, security, dan arsitektur kini menjelaskan bind mount host `/opt/new-reminder/baileys_auth:/app/.baileys_auth`, migrasi dari named volume, backup/restore, dan batasan satu worker pemilik session.
- **Pending reminder context kini multi-row per nomor** (`prisma/migrations/20260515130000_pending_multi_row`): PK lama tunggal `phone` diganti composite `(phone, date, reminder_id)` + kolom `created_at` untuk audit urutan. Sebelumnya, kalau dua reminder aktif di hari sama pada nomor yang sama, baris kedua menimpa baris pertama sehingga balasan `1` selalu mengonfirmasi reminder paling akhir terkirim. Sekarang setiap reminder yang dikirim menyimpan baris terpisah, sehingga balasan `1` mengikuti FIFO (paling lama belum dijawab). Reply bot menyebut reminder yang dikonfirmasi dan menampilkan daftar pending tersisa beserta instruksi membalas `1` lagi. Saat tidak ada pending sama sekali, bot membalas "Tidak ada reminder aktif saat ini." (fallback `absen_pagi` dihilangkan).
- **`db.clearPendingReminderContext(phone, reminderId, date)` breaking signature**: parameter `reminderId` kini wajib agar penghapusan tertarget pada baris yang benar; helper baru `db.listPendingReminders(phone, date)`, `db.getOldestPendingReminder(phone, date)`, `db.clearAllPendingForPhone(phone, date)` ditambahkan; `db.getPendingReminderContext()` dihapus.

### Added

- **Tim kerja (work teams) — pengelompokan pegawai untuk target reminder**: model Prisma baru `Team` & `TeamMember` (M:N user↔tim, cascade delete saat user dihapus), kolom `team_id` di `ReminderDefinition` (FK `SET NULL`). Migration `prisma/migrations/20260515120000_work_teams`. Target reminder kini `all_active` | `team` | `custom`; dispatcher di `src/modules/scheduler.ts` menambah cabang `team` yang menarik anggota via `db.listTeamMemberPhones()` dan tetap memvalidasi `is_active`, `hari_kerja`, cuti, serta completion. Endpoint baru `GET/POST/PATCH/DELETE /api/v1/teams`, `GET/POST/PUT /api/v1/teams/:id/members`, `DELETE /api/v1/teams/:id/members/:phone`. Dashboard: halaman **Tim Kerja** (list + create + delete) dan **Detail Tim** (rename + checklist anggota dari daftar user aktif). Form create/edit reminder mendapat opsi target "Tim kerja" + dropdown tim. Audit log mencatat aksi `team_*`. Unit test: `test/unit/scheduler-team.test.ts`.
- **Manajemen pengguna di dashboard — DELETE & bulk add CSV**: endpoint `DELETE /api/v1/users/:phone` (cascade clean attendance/flow/pending/auto-resend/leave/rate-limit + Prisma cascade ke deliveries & participants) dan `POST /api/v1/users/bulk` (CSV `nomor,nama`, paste textarea di dashboard, summary inserted/updated/skipped/errors per baris). Tombol "Hapus pengguna" di modal edit + tombol "Bulk Add (CSV)" di header. Service shareable `src/services/user-import.service.ts` dengan opsi `columnOrder` (`phone,name` untuk web, `name,phone` untuk CLI legacy).
- **Sinkronisasi hari libur nasional yang robust** (`src/services/holiday-sync.service.ts`): timeout per-request (`AbortController`), exponential-backoff retry (5xx/429/network), validasi schema, fail-fast pada 4xx non-429, `Promise.allSettled` per tahun, dan commit atomic via `prisma.$transaction` (`replaceNational`). Default: hanya commit jika seluruh tahun target sukses (`HOLIDAY_SYNC_REQUIRE_ALL_YEARS`). Startup sync dijalankan otomatis bila data terakhir > `HOLIDAY_SYNC_MAX_AGE_HOURS` atau tabel kosong. Command admin baru `#syncholiday` untuk trigger manual. Metrics Prometheus: `holiday_sync_total{result}`, `holiday_sync_duration_seconds`, `holiday_sync_last_success_timestamp`, `holiday_count{is_national}`. Env baru: `HOLIDAY_API_URL`, `HOLIDAY_API_TIMEOUT_MS`, `HOLIDAY_API_RETRY_MAX`, `HOLIDAY_API_RETRY_BASE_MS`, `HOLIDAY_SYNC_REQUIRE_ALL_YEARS`, `HOLIDAY_SYNC_MAX_AGE_HOURS`.
- **`npm run dev:dashboard:stack`**: menjalankan `start:web` dan `dev:dashboard` dalam satu proses (`concurrently`); Vite dijeda oleh `scripts/wait-dashboard-api.cjs` sampai `127.0.0.1:$PORT` menerima TCP agar menghindari race proxy `ECONNREFUSED`.
- **`docker-compose.coolify.yml`**: Compose tiga service (scheduler, worker, web) dengan `DATABASE_URL` / `REDIS_URL` dari luar stack; panduan Coolify di `docs/docker-deployment.md` § 10.
- **SPA dashboard (MVP UI)**: navigasi hash, ringkasan (`/overview`), CRUD/filter reminder, detail (peserta kustom, preview template, tes kirim), user, riwayat pengiriman, jadwal hari ini/besok, audit log, manajemen API key (`dashboard/src/`).
- **Reminder operations dashboard** (`REMINDER_ROLE=web`): Fastify REST `/api/v1/*`, JWT admin + refresh cookie + CSRF mutasi, API key (`read`/`write`), SPA Vite di `dashboard/`, metrik `web_http_requests`, enqueue uji `enqueueInitialReminderAdhoc`, target reminder **`custom`** + tabel `ReminderParticipant`; skrip `npm run web:bootstrap-admin`.
- **Antrian BullMQ** (`src/queues/reminder-queue.ts`): pengiriman reminder melalui Redis queue dengan payload `initial` dan `followup`; worker outbound dengan konkurensi dan throttle terkonfigurasi.
- **Tabel `reminder_deliveries`** (Prisma `ReminderDelivery`): audit status outbound per pengiriman — `QUEUED`, `SENT`, `FAILED`, `SKIPPED`, `EXPIRED`; scheduler menulis baris sebelum enqueue; worker memperbarui sesuai hasil job.
- **Handler BullMQ `failed`**: jika job punya `deliveryId` dan baris masih `QUEUED`, ditandai `FAILED` setelah retry habis (mis. saat WhatsApp belum siap).
- **Infrastruktur Redis** (`src/infra/redis.ts`, `src/infra/outbound-throttle.ts`): throttle antar pengiriman outbound per nomor memakai Redis agar aman dengan beberapa proses worker paralel.
- **Service layer**:
  - `src/services/reminder-eligibility.service.ts` — validasi hari kerja user sebelum enqueue.
  - `src/services/followup-message.service.ts` — template pesan susulan dinamis.
  - `src/services/quick-reply.service.ts` — logika penanganan quick reply `1`/`2`/`3`/`4`.
- **Interface layer** `src/interfaces/whatsapp/message.controller.ts` + `incoming-message.ts`; `handler.ts` menjadi re-export stabil untuk backward compatibility.
- **Repository layer** lengkap: `user`, `reminder`, `reminder-delivery`, `flow`, `pending`, `auto-resend`, `holiday`, `leave`, `rate-limit`, `sent-message`, `settings`.
- **Prisma ORM** (`src/infra/prisma.ts`): migrasi ke Prisma client menggantikan akses `pg` langsung; skema lengkap di `prisma/schema.prisma`.
- **Skrip import massal user** `npm run users:import -- <path-csv>`: memasukkan data pegawai dari CSV (`Nama,08xxxx` atau `Nama,62xxxx`) dengan normalisasi nomor dan upsert.
- **Child logger Pino** per layer (`scheduler`, `queue`, `whatsapp`, `handler`) + redact otomatis untuk field `body` / `*.body` agar konten pesan tidak tersimpan di log.
- **Sentry integration** (`@sentry/node`) untuk error monitoring di produksi.
- **Unit test** `reminder-eligibility`, `followup-message`, `quick-reply`; integration test `reminder-delivery.repository` dan `user.repository` (opsional DB nyata).
- **Documentation**:
  - `docs/data-migration.md` — catatan migrasi Prisma / tabel `reminder_deliveries`.
  - `docs/technical-architecture.md` — arsitektur teknis sistem.

### Changed

- **Dashboard form pengguna**: input "Jam reminder pagi/sore" dihapus dari form tambah/edit. Jam pengiriman ditentukan oleh tiap `ReminderDefinition.time`, bukan field per-user (yang hanya dipakai sebagai default global via `#setdefault`). Komentar penegas ditambahkan di `src/modules/scheduler.ts` bahwa hari libur nasional men-override `user.hari_kerja` (short-circuit sebelum filter hari kerja). Unit test baru: `test/unit/scheduler-holiday.test.ts`, `test/unit/user-import.service.test.ts`.
- Dashboard web UI dimigrasikan ke `@bpsprovkaltara/design-system` (Tailwind + shadcn/ui) dengan shell/layout baru, komponen tabel/form/badge konsisten, dan typography Fraunces + IBM Plex.
- **Deployment mode**: Docker Compose dipisah menjadi service `reminder-scheduler` (enqueue + HTTP) dan `reminder-worker` (Baileys + konsumer); volume Baileys auth hanya dipasang pada worker.
- **NPM scripts**: tambah `start:scheduler`, `start:worker`, `test:integration` untuk operasional terpisah secara lokal.
- **Outbound throttle**: dipindah dari `Map` in-memory ke Redis agar konsisten di multi-instance.
- **Pause/resume worker**: saat koneksi WhatsApp `close` (bukan hanya `logout`), worker BullMQ outbound di-pause; saat `open` kembali, di-resume — mengurangi job gagal saat reconnect.
- **Test runner**: skrip `npm test` memuat eksplisit `test/*.test.*`, `test/unit/`, dan `test/integration/` agar semua berkas tes terpanggil tanpa globstar.

### Fixed

- Urutan argumen `healthServer.listen` pada mode monolith disesuaikan menjadi `(port, host)`.

---

## [0.1.0] — 2026-04-28

### Added

- Inisialisasi proyek reminder WhatsApp berbasis Node.js + TypeScript.
- Integrasi Baileys untuk koneksi WhatsApp dan penanganan pesan masuk.
- Scheduler reminder berbasis cron dan command user/admin dasar.
- Endpoint health check (`/health`) dan metrik Prometheus (`/metrics`).
- Konfigurasi deployment Docker dan dokumentasi operasional awal.
