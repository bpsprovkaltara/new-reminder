# CLAUDE Project Guide

Dokumen ini berisi konteks proyek agar agent/kontributor bisa bekerja konsisten.

## Ringkasan Proyek

- **Nama**: `new-reminder`
- **Tujuan**: Bot WhatsApp untuk reminder kegiatan pegawai (absensi pagi/sore)
- **Runtime**: Node.js (CommonJS) + TypeScript
- **Versi**: 0.1.0
- **Entry point**: `src/index.ts`
- **Package manager**: npm

## Arsitektur Sistem

Aplikasi berjalan dalam empat mode via `REMINDER_ROLE`:

| Mode | Deskripsi |
|------|-----------|
| `all` | Monolith — default lokal, menjalankan scheduler + worker sekaligus |
| `scheduler` | Hanya enqueue job ke BullMQ + HTTP health |
| `worker` | Hanya konsumsi antrian BullMQ + koneksi Baileys (WhatsApp) |
| `web` | Fastify REST API + SPA dashboard (tanpa Baileys) |

**Alur reminder**: Scheduler (cron tiap menit) → `enqueueInitialReminder` → BullMQ Redis queue → Worker → Baileys → WhatsApp user → Quick reply → `handleMessage` → DB

## Struktur Kode Penting

```
src/
├── index.ts                          # Bootstrap, health server, lifecycle
├── logger.ts                         # Pino child loggers per layer
├── metrics.ts                        # Prometheus metrics (prom-client)
├── config/
│   ├── env.ts                        # Semua env vars dengan default
│   ├── defaults.ts                   # Konstanta domain (pesan, waktu, dsb.)
│   └── time.ts                       # Helper waktu & speed multiplier
├── db/
│   ├── database.ts                   # Facade query (abstraksi atas repositories)
│   └── types.ts                      # Tipe domain DB (ReminderDefinition, dll.)
├── infra/
│   ├── prisma.ts                     # Prisma client singleton
│   ├── redis.ts                      # ioredis connection (+ duplicateRedis)
│   └── outbound-throttle.ts          # Throttle per nomor berbasis Redis
├── adapters/messaging/
│   ├── port.ts                       # Interface MessagingPort
│   └── baileys.adapter.ts            # Implementasi Baileys
├── interfaces/whatsapp/
│   ├── incoming-message.ts           # Tipe IncomingMessage
│   └── message.controller.ts         # Routing pesan & semua command WhatsApp
├── modules/
│   ├── handler.ts                    # Re-export stabil IncomingMessage + handleMessage
│   ├── whatsapp.ts                   # Baileys client lifecycle
│   ├── scheduler.ts                  # Cron reminder, health report, holiday sync
│   └── reminder-events.ts            # Event emitter antar modul
├── queues/
│   └── reminder-queue.ts             # BullMQ Queue + Worker + job payload types
├── repositories/
│   ├── user.repository.ts
│   ├── reminder.repository.ts
│   ├── reminder-delivery.repository.ts
│   ├── reminder-participant.repository.ts
│   ├── team.repository.ts
│   ├── flow.repository.ts
│   ├── pending.repository.ts
│   ├── auto-resend.repository.ts
│   ├── holiday.repository.ts
│   ├── leave.repository.ts
│   ├── rate-limit.repository.ts
│   ├── sent-message.repository.ts
│   ├── settings.repository.ts
│   ├── admin-user.repository.ts
│   ├── admin-refresh-token.repository.ts
│   ├── admin-audit.repository.ts
│   └── api-key.repository.ts
├── services/
│   ├── reminder-eligibility.service.ts   # Cek hari kerja user
│   ├── followup-message.service.ts       # Template pesan susulan
│   ├── quick-reply.service.ts            # Logika quick reply
│   ├── holiday-sync.service.ts           # Sinkronisasi hari libur nasional
│   └── user-import.service.ts            # Import massal user dari CSV
├── web/
│   ├── server.ts                         # Fastify REST API + SPA host
│   └── auth-helpers.ts                   # JWT, CSRF, API key helpers
├── scripts/
│   ├── import-users.ts               # Skrip import massal user dari CSV
│   └── bootstrap-web-admin.ts        # Buat akun admin web pertama
└── utils/
    └── messageBody.ts                # Helper ekstrak body pesan WhatsApp

prisma/
└── schema.prisma                     # Skema Prisma (PostgreSQL)

test/
├── *.test.ts / *.test.js             # Unit test umum
├── unit/                             # Unit test per service
└── integration/                      # Integration test (butuh DB nyata)
```

## Model Data (Prisma)

| Model | Tabel | Keterangan |
|-------|-------|------------|
| `User` | `users` | Pegawai, preferensi waktu, hari kerja, max_followups |
| `ReminderDefinition` | `reminder_definitions` | Jadwal reminder: waktu, hari, target (`all_active`/`team`/`custom`), team_id |
| `Team` | `teams` | Kelompok kerja; M:N dengan `TeamMember` |
| `TeamMember` | `team_members` | Keanggotaan tim — composite PK `(team_id, phone)` |
| `ReminderParticipant` | `reminder_participants` | Daftar nomor kustom untuk target `custom` |
| `ReminderDelivery` | `reminder_deliveries` | Audit status outbound: `QUEUED/SENT/FAILED/SKIPPED/EXPIRED` |
| `ReminderCompletion` | `reminder_completion` | Konfirmasi selesai per `(phone, date, reminderId)` |
| `AttendanceLog` | `attendance_log` | Log konfirmasi absensi — composite PK `(phone, date, type)` |
| `SentMessageLog` | `sent_message_log` | Idempotency key pengiriman |
| `FlowState` | `flow_state` | State percakapan multi-langkah per nomor |
| `PendingReminderContext` | `pending_reminder_context` | Reminder pending per `(phone, date, reminderId)` — FIFO |
| `AutoResendState` | `auto_resend_state` | State follow-up otomatis per `(phone, date, reminderId)` |
| `LeaveRequest` | `leave_requests` | Pengajuan izin/cuti pegawai |
| `Holiday` | `holidays` | Kalender libur nasional |
| `RateLimit` | `rate_limit` | Throttle pesan masuk per nomor |
| `Setting` | `settings` | Key-value konfigurasi runtime |
| `AdminUser` | `admin_users` | Akun admin dashboard web |
| `AdminRefreshToken` | `admin_refresh_tokens` | Refresh token dengan rotasi family-based |
| `ApiKey` | `api_keys` | API key untuk akses programatik (scope `read`/`write`) |
| `AdminAuditLog` | `admin_audit_logs` | Audit trail aksi admin dan API key |

## Command WhatsApp

**User**: `#help`, `#status`, `#jadwal`, `#riwayat`, `#nama`, `#hari`, `#setwaktu`, `#maxpengingat`, `#izin`, `#pause`, `#resume`, `#waktu`

**Admin**: `#users`, `#adduser`, `#removeuser`, `#broadcast`, `#setdefault`, `#statuspegawai`, `#libur`, `#syncholiday`, `#test`, `#reminderlist`, `#reminderadd`, `#reminderedit`, `#reminderon`, `#reminderoff`, `#remindertest`

**Quick reply**: `1` (hadir pagi), `2` (hadir sore), `3`, `4`

## Perintah yang Sering Dipakai

```bash
npm install
npm run dev                    # Jalankan monolith (all)
npm run start:scheduler        # Hanya scheduler
npm run start:worker           # Hanya worker
npm run start:web              # Hanya web role (Fastify + SPA)
npm run dev:dashboard          # Vite dev server untuk SPA
npm run dev:dashboard:stack    # web + Vite dalam satu proses
npm run build:dashboard        # Build SPA ke dashboard/dist
npm run build                  # Build dashboard + TypeScript ke dist/
npm run lint                   # Type-check (tsc --noEmit)
npm run test                   # Semua test
npm run test:integration       # Integration test saja
npm run web:bootstrap-admin    # Buat akun admin web pertama
npm run prisma:migrate         # Terapkan migrasi DB
npm run prisma:generate        # Regenerate Prisma client
npm run users:import -- <csv>  # Import massal pegawai dari CSV
```

## Aturan Kontribusi Teknis

- Gunakan TypeScript dengan style existing project (CommonJS, strict)
- Prioritaskan perubahan kecil, jelas, dan teruji
- Jika menambah variabel env baru, update:
  - `src/config/env.ts`
  - `.env.example`
  - README.md (tabel env vars)
- Jangan mengubah perilaku command WhatsApp tanpa update dokumentasi user/admin
- Logika domain baru masuk `src/services/`, akses DB baru masuk `src/repositories/`
- Jangan simpan state penting di in-memory (gunakan Redis atau DB)

## Checklist Sebelum Selesai

1. `npm run lint` harus lolos (no TypeScript errors)
2. `npm run test` untuk area yang terdampak
3. Health endpoint `/readyz` dan `/livez` masih berjalan
4. Tulis update di `CHANGELOG.md` jika ada perubahan fungsional
5. Jika ada skema DB baru: buat Prisma migration dan update `docs/data-migration.md`

## Keamanan dan Rahasia

- Jangan commit secret/kredensial ke repository
- `DATABASE_URL`, `REDIS_URL`, token, dan nomor sensitif harus dari environment
- Hindari logging data sensitif (`body` dan `*.body` sudah di-redact di Pino)
- `HEALTH_TOKEN` untuk mengamankan endpoint health di produksi

## Dokumentasi Referensi

- `README.md` — dokumentasi umum & cara penggunaan
- `docs/architecture.md` — arsitektur C4 dan alur data reminder
- `docs/api.md` — referensi REST API lengkap
- `docs/database.md` — skema database & ERD
- `docs/development.md` — panduan setup lokal & debugging
- `docs/deployment.md` — deployment Docker Compose & VPS
- `docs/docker-deployment.md` — deployment di VPS dengan Docker (berbahasa Indonesia)
- `docs/runbook.md` — incident playbook & metrik Prometheus
- `docs/data-migration.md` — catatan migrasi skema Prisma
- `docs/technical-architecture.md` — arsitektur teknis detail (berbahasa Indonesia)
- `CHANGELOG.md` — riwayat perubahan fungsional
- `CONTRIBUTING.md` — panduan kontribusi & standar kode
- `SECURITY.md` — kebijakan keamanan & reporting
