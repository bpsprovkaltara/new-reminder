# Changelog

All notable changes to this project are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

### Added

- **`docker-compose.coolify.yml`**: Compose tiga service (scheduler, worker, web) dengan `DATABASE_URL` / `REDIS_URL` dari luar stack; panduan Coolify di `docs/docker-deployment.md` § 9.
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
