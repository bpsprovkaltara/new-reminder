# Changelog

All notable changes to this project are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

### Security

- **Audit remediation 2026-08-22** (lihat `docs/2026-08-22-audit-remediation.md`):
  - `/metrics` kini fail-closed: tanpa `HEALTH_TOKEN`, endpoint mengembalikan 401 (sebelumnya terbuka). `/livez` dan `/readyz` tetap terbuka untuk probe orchestrator.
  - Guard SSRF callback URL dijalankan penuh juga saat request diterima (bukan hanya di worker): loopback/IP privat/link-local/metadata/DNS gagal ditolak `400 unsafe_callback_url`.
  - Body pesan masuk WhatsApp tidak lagi dicatat di log handler; hanya metadata ber-redaksi (`phoneMasked`, `bodyLength`).
  - Header keamanan baseline: CSP `default-src 'none'` untuk respons API/health, `frame-ancestors 'none'` global, HSTS saat mode secure.
  - CSV data pegawai (PII) di-untrack dari git; import tetap bisa via `pnpm users:import -- <path-lokal>`.

### Changed

- **Breaking config**: `WEB_JWT_REFRESH_SECRET` dihapus — refresh token memang opaque random bytes ber-hash SHA-256 (bukan JWT), jadi secret ini tidak pernah dipakai. Hapus variabel dari `.env`; yang wajib hanya `WEB_JWT_ACCESS_SECRET`.
- `WEB_TRUST_PROXY` default kini `true` (rate limit menekan IP klien asli di balik reverse proxy). Set `false` eksplisit hanya bila aplikasi diekspos langsung tanpa proxy.
- `.env.example`: `WEB_COOKIE_SECURE=false` diganti kosong agar ikut default aman kode (secure otomatis saat `NODE_ENV=production`).
- Scheduler kini memakai leader lock Redis (`reminder:scheduler:leader:*`): replika kedua role `scheduler` idle alih-alih double-dispatch. Lock TTL 90s, direnew per tick; release saat shutdown.
- Dedup initial reminder kini berlapis: dispatch log `SentMessageLog` (kunci identik jobId BullMQ) + partial unique index DB `(phone, date, reminder_id) WHERE kind='INITIAL' AND slot_time<>'test'` (migrasi `20260822120000`). Test-send ad-hoc (`slot_time='test'`) tetap bebas dikirim berulang.
- Job antrean yang habis retry di luar jendela SLA kini berstatus `EXPIRED` (`skipReason=sla_expired`), bukan `FAILED` — konsisten dengan kontrak "tidak ada kirim telat".
- Alert kegagalan ke admin WhatsApp kini melewati throttle per-nomor yang sama seperti traffic outbound biasa.

### Added

- Test integrasi worker `reminder-outbound` dan `notification-outbound`: SLA EXPIRED, skip suppression/cuti/completion, transisi SENT, penjadwalan follow-up Fibonacci, konsumsi sekali mapping msgId 463.
- Seam test: override transport WhatsApp (`wa._test.setSendMessageOverride`) dan akses langsung prosesor antrean via `_test`.

### Changed

- **Dashboard routing diganti ke TanStack Router file-based**: hand-rolled `window.location` router di `DashboardApp.tsx` dihapus; tiap view jadi satu file route di `apps/web/src/routes` (contoh `_authenticated.deliveries.tsx`). Layout `_authenticated` (pathless) menjalankan guard auth via `beforeLoad` (`/api/v1/auth/me`, redirect ke `/login`) + guard admin untuk `/audit` dan `/settings`; `AuthenticatedShell` jadi komponen layout. URL tetap kompatibel (`/reminder/$id`, `/team/$id`, filter deliveries kini query param URL via zod `validateSearch`). Path tak dikenal memunculkan 404 terstyled dari splat `_authenticated/$`. `pnpm --filter web exec tsr generate` meregenerasi `routeTree.gen.ts`.
- **Big-bang framework migration**: backend is **NestJS** (`apps/api`, roles `web`/`scheduler`/`worker`/`all`); dashboard is **TanStack Start** (`apps/web`). Fastify monolith entry (`src/index.ts`) and Vite `dashboard/` are removed. Prisma/Redis/BullMQ/Baileys contracts (`/api/v1/*`, job payloads) unchanged.
- Monorepo npm workspaces: `apps/api`, `apps/web`, `packages/shared`.
- Docker: single Fastify process per role (see "Single-process web deployment" below for `web`/`all`).

### Changed — Single-process web deployment

- **`web`/`all` roles now run one Node process, not three.** TanStack Start builds in SPA mode (`spa: { enabled: true }` in `apps/web/vite.config.ts`) instead of server-rendering; Fastify (`registerStaticRoutes`, `apps/api/src/domain/web/routes/static.ts`) serves the built SPA — default `apps/web/.output/public`, overridable via `WEB_DASHBOARD_STATIC_DIR` — falling back to the prerendered `_shell.html` app shell (read once at boot, not per request) for any non-`/api/` route that doesn't match a static file, so deep links (e.g. `/reminders`) work on refresh. `/api/v1/*` keeps winning over the static `/` prefix.
- `scripts/web-proxy.cjs` and the internal Nitro UI process are removed; `scripts/docker-entrypoint.sh` no longer forks three processes behind a hand-rolled reverse proxy. This also fixes two latent bugs the proxy had: no socket timeout / no `req.on('error')` (an aborted client request could crash the process with an unhandled `ECONNRESET`), and it never forwarded the real client IP (`X-Forwarded-For`) while overwriting `Host`, so with `WEB_TRUST_PROXY=false` Fastify saw every request as `127.0.0.1` — the login rate limit was effectively one shared bucket for all clients, not per-IP.
- `prisma migrate deploy` in `docker-entrypoint.sh` now runs only for the `web`/`all` roles instead of every role, so `scheduler`/`worker`/`web` starting together no longer race the same migration concurrently.
- `Dockerfile` runner stage only copies `apps/web/.output/public` (the static SPA) from the builder, not the unused `.output/server` (Nitro SSR/prerender bundle, build-time only).

### Added

- **Ops visibility (Ack 463 / reach-out)**: `GET/DELETE /api/v1/ops/reachout-blocks`, overview enrichment (`ops.outboundQueueDepth`, `reachoutRestrictedToday`), kartu blokir di dashboard Overview dengan clear manual + audit log.
- **Hari libur & cuti di dashboard**: API `/api/v1/holidays`, `/api/v1/leaves` (+ cancel) dan halaman `#holidays` / `#leaves`.
- **Analytics ringan**: `GET /api/v1/analytics/completions` (completion rate hari ini per reminder).
- Soft-delete reminder: `DELETE /api/v1/reminders/:id` menonaktifkan (bukan hard delete) jika sudah ada riwayat `reminder_deliveries`.

### Changed

- **Architecture split (no behavior change)**:
  - Doc↔code Fibonacci: `defaults.FIBONACCI_INTERVALS` + `enqueueFollowupReminder` cross-linked with `docs/architecture.md`.
  - DB facade split into `src/db/facades/*` with `database.ts` as barrel re-export (callers unchanged).
  - Web routes split into `src/web/routes/*` + `src/web/auth.ts`; `server.ts` is bootstrap-only.
  - WhatsApp module split into `src/modules/whatsapp/*` with thin re-export at `whatsapp.ts`.
- **Dashboard UI/UX consistency**: StatusBadge memakai `variant` DS (mapping tone terpusat), konfirmasi destruktif via `ConfirmDialog` (bukan `window.confirm`), tabel Schedule/Audit/TeamDetail memakai `DataTable`, login/shell memakai token semantic, refresh seragam "Muat ulang", dan komponen mati lokal (`PageHeader`/`SectionLabel`/`skeletons`) dihapus.
- Breadcrumb multi-level untuk detail reminder/tim; filter bar Reminder/Pengguna dalam `Card`; toast setelah create/delete.
- Overview: KPI completion rate + link pengiriman `SKIPPED` dari kartu blokir reach-out.

### Fixed

- **Notifikasi aplikasi eksternal stuck "pending" akibat WhatsApp ack error 463 ("account reach-out restriction")**. Sebelumnya `wa.sendMessage` mengembalikan sukses begitu socket menerima pesan tanpa menunggu ack; ack 463 yang datang asinkron lewat `messages.update` hanya di-log sehingga notifikasi tidak pernah jadi `FAILED` dan webhook gagal tidak terkirim — pemanggil (mis. suaraku) tidak pernah tahu pengiriman gagal. Sekarang:
  - **Rekonsiliasi 463 → status notifikasi**: `processNotificationJob` menyimpan pemetaan `msgId → notificationId` di Redis (`src/infra/notification-msgid-map.ts`); handler 463 di `src/modules/whatsapp.ts` melakukan lookup, menandai notifikasi `FAILED` (`last_error=wa_ack_463_reachout`), dan mengirim webhook `FAILED` (`error=reachout_restricted`) secara idempoten.
  - **Enforcement supresi**: setiap 463 memblokir outreach ke nomor tersebut di Redis (`src/infra/reachout-suppression.ts`, TTL `REACHOUT_BLOCK_TTL_MS`). Job notifikasi/reminder berikut ke nomor terblokir di-skip tanpa memanggil socket (notifikasi → `FAILED`, reminder → `SKIPPED`/`reachout_restricted`), menghentikan banjir pesan yang memperparah restriksi. Blokir dicabut otomatis saat nomor mengirim pesan masuk (`clearReachOut` di `handleMessage`).
  - **Peringatan webhook nonaktif**: worker/monolith kini menulis `console.error` mencolok saat `NOTIFY_WEBHOOK_SECRET` kosong, karena tanpa secret callback status SENT/FAILED tidak pernah dikirim (penyebab lain status "pending").
  - Env baru: `REACHOUT_BLOCK_TTL_MS` (default `86400000` = 24 jam).

### Added

- **Baileys auth state migrated to Postgres** (`whatsapp_auth_state` table, migration `20260623110000_whatsapp_auth_state`): auth creds and Signal keys are persisted via `useDBAuthState` in `src/adapters/messaging/db-auth-state.ts` instead of the filesystem. Sessions now survive container redeploys without bind mounts.
- New `BAILEYS_SESSION_ID` env var to identify the WhatsApp auth session in the DB (default: `default`). Safe for multi-instance setups with distinct IDs.
- On logout (401), auth state rows for the session are deleted from the DB automatically.
- `/wa/qr` endpoint on the worker health server: returns QR code as a base64 data URL (`dataUrl`), raw QR string, `generatedAt`, `connected`, and full pairing status. Polls at 4-second intervals until connected.
- `/api/v1/wa/qr` web API endpoint (auth required) that proxies the worker QR state for the dashboard.
- **"Koneksi WhatsApp" card** on the dashboard Overview page (`WaConnectionCard`): shows a scannable QR image when available, pairing code when pairing mode is active, or "Tersambung" when connected. Auto-polls every 4 seconds and stops once connected.
- `qrPending` field added to the `/health` response.
- Unit tests for DB auth state round-trip (`test/unit/db-auth-state.test.ts`): creds persistence, Buffer value round-trip, and null-delete behaviour.

### Security

- **Notification API SSRF/IDOR hardening** (notification API untuk aplikasi eksternal):
  - **SSRF guard webhook**: `callbackUrl` kini divalidasi resolusi DNS-nya; host yang menunjuk ke alamat loopback/privat/link-local (termasuk metadata cloud `169.254.169.254`), CGNAT, multicast, dan padanan IPv6 (ULA/link-local/loopback) ditolak. Kredensial di URL (`user:pass@`) ditolak. Worker memvalidasi ulang sebelum `fetch` (payload BullMQ bisa di-replay) dan tidak mengikuti redirect (`redirect: 'manual'`) untuk menutup bypass via `Location`. Opt-out operator via `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS=true` untuk callback internal yang disengaja.
  - **Idempotency key per-principal**: `idempotency_key` tidak lagi unik global; constraint diganti composite `(created_by_api_key_id, idempotency_key)` (`prisma/migrations/20260623100000_notif_idem_actor_scope`). Lookup dedup discope ke pembuat, mencegah kebocoran lintas-aktor / collision.
  - **Isolasi baca notifikasi**: `GET /api/v1/notifications` dan `GET /api/v1/notifications/:id` dengan API key hanya mengembalikan notifikasi milik key tersebut; baris milik aktor lain → `404`. Admin tetap melihat semua.
  - Env baru: `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS` (default `false`).

### Changed

- **`docker-compose.yml`** — hapus Postgres/Redis lokal; app services join `storage_internal` dan memakai shared `postgres` + `redis` dari repo `infrastructure`. `DATABASE_URL` / `REDIS_URL` dari `.env` (lihat `.env.docker.example`).
- **Dokumentasi session WhatsApp** — README, deployment, Docker/Coolify, runbook, development, security, dan arsitektur kini menjelaskan bind mount host `/opt/new-reminder/baileys_auth:/app/.baileys_auth`, migrasi dari named volume, backup/restore, dan batasan satu worker pemilik session.
- **Pending reminder context kini multi-row per nomor** (`prisma/migrations/20260515130000_pending_multi_row`): PK lama tunggal `phone` diganti composite `(phone, date, reminder_id)` + kolom `created_at` untuk audit urutan. Sebelumnya, kalau dua reminder aktif di hari sama pada nomor yang sama, baris kedua menimpa baris pertama sehingga balasan `1` selalu mengonfirmasi reminder paling akhir terkirim. Sekarang setiap reminder yang dikirim menyimpan baris terpisah, sehingga balasan `1` mengikuti FIFO (paling lama belum dijawab). Reply bot menyebut reminder yang dikonfirmasi dan menampilkan daftar pending tersisa beserta instruksi membalas `1` lagi. Saat tidak ada pending sama sekali, bot membalas "Tidak ada reminder aktif saat ini." (fallback `absen_pagi` dihilangkan).
- **`db.clearPendingReminderContext(phone, reminderId, date)` breaking signature**: parameter `reminderId` kini wajib agar penghapusan tertarget pada baris yang benar; helper baru `db.listPendingReminders(phone, date)`, `db.getOldestPendingReminder(phone, date)`, `db.clearAllPendingForPhone(phone, date)` ditambahkan; `db.getPendingReminderContext()` dihapus.

### Added

- **Pedoman integrasi notifikasi WhatsApp** (`docs/notification-integration-guide.md`): panduan lengkap untuk aplikasi eksternal — autentikasi API key, format request/response, idempotency, polling status, verifikasi webhook HMAC (contoh Node.js & Python), error codes, best practices, dan troubleshooting.
- **Layanan notifikasi WhatsApp ad-hoc** (`POST/GET /api/v1/notifications`): aplikasi eksternal dapat mengirim pesan teks ke user terdaftar via API key (scope `write`). Pengiriman async lewat queue `notification-outbound`; worker Baileys mengirim via sesi WhatsApp yang sama dengan reminder. Status `QUEUED`/`SENT`/`FAILED`/`EXPIRED` disimpan di tabel `notifications` (migration `20260620120000_notifications`). Dukungan `idempotencyKey`, `callbackUrl`, dan webhook callback bertanda tangan HMAC (`X-Signature: sha256=...`, secret `NOTIFY_WEBHOOK_SECRET`). Env baru: `NOTIFY_SLA_MINUTES`, `NOTIFY_WEBHOOK_SECRET`, `NOTIFY_WEBHOOK_MAX_ATTEMPTS`, `NOTIFY_MESSAGE_MAX_LENGTH`, `NOTIFY_DEFAULT_CALLBACK_URL`.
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

- **Resolusi pesan masuk `@lid` (Linked ID)**: WhatsApp kini mengirim banyak pesan 1:1 dari JID `@lid` alih-alih `62xxx@s.whatsapp.net`. Worker sebelumnya hanya mengandalkan cache `contacts.upsert` (sering kosong saat startup) sehingga `#help` dan quick reply diabaikan dengan log `unresolved phone identity`. Perbaikan: gunakan `remoteJidAlt`/`participantAlt` dari Baileys, `signalRepository.lidMapping.getPNForLID`, prefetch mapping user aktif saat koneksi `open`, fallback USync, serta listener `contacts.update`. Notifikasi `BOT_STARTED` ditunda 25 detik agar initial sync selesai dan mengurangi error ack `463` (account reach-out restriction). Modul baru `src/modules/whatsapp-lid.ts` + unit test `test/unit/whatsapp-lid.test.ts`.

- Urutan argumen `healthServer.listen` pada mode monolith disesuaikan menjadi `(port, host)`.

---

## [0.1.0] — 2026-04-28

### Added

- Inisialisasi proyek reminder WhatsApp berbasis Node.js + TypeScript.
- Integrasi Baileys untuk koneksi WhatsApp dan penanganan pesan masuk.
- Scheduler reminder berbasis cron dan command user/admin dasar.
- Endpoint health check (`/health`) dan metrik Prometheus (`/metrics`).
- Konfigurasi deployment Docker dan dokumentasi operasional awal.
