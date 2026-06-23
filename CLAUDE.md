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

Aplikasi berjalan dalam tiga mode via `REMINDER_ROLE`:

| Mode | Deskripsi |
|------|-----------|
| `all` | Monolith — default lokal, menjalankan scheduler + worker sekaligus |
| `scheduler` | Hanya enqueue job ke BullMQ + HTTP health |
| `worker` | Hanya konsumsi antrian BullMQ + koneksi Baileys (WhatsApp) |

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
│   ├── flow.repository.ts
│   ├── pending.repository.ts
│   ├── auto-resend.repository.ts
│   ├── holiday.repository.ts
│   ├── leave.repository.ts
│   ├── rate-limit.repository.ts
│   ├── sent-message.repository.ts
│   └── settings.repository.ts
├── services/
│   ├── reminder-eligibility.service.ts   # Cek hari kerja user
│   ├── followup-message.service.ts       # Template pesan susulan
│   └── quick-reply.service.ts            # Logika quick reply
├── scripts/
│   └── import-users.ts               # Skrip import massal user dari CSV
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
| `User` | `users` | Pegawai, preferensi waktu, hari kerja |
| `ReminderDelivery` | `reminder_deliveries` | Audit status outbound: `QUEUED/SENT/FAILED/SKIPPED/EXPIRED` |
| `SentMessageLog` | `sent_message_log` | Idempotency key pengiriman |
| `AttendanceLog` | `attendance_log` | Log konfirmasi absensi |
| + lainnya | | Holiday, leave, settings, flow state, dll. |

## Command WhatsApp

**User**: `#help`, `#status`, `#jadwal`, `#nama`, `#hari`, `#setwaktu`, `#maxpengingat`, `#pause`

**Admin**: `#users`, `#adduser`, `#removeuser`, `#broadcast`, `#setdefault`, `#statuspegawai`, `#libur`, `#test`, `#reminderlist`, `#reminderadd`, `#reminderedit`, `#reminderon`, `#reminderoff`, `#remindertest`

**Quick reply**: `1` (hadir pagi), `2` (hadir sore), `3`, `4`

## Perintah yang Sering Dipakai

```bash
npm install
npm run dev                    # Jalankan monolith (all)
npm run start:scheduler        # Hanya scheduler
npm run start:worker           # Hanya worker
npm run lint                   # Type-check (tsc --noEmit)
npm run test                   # Semua test
npm run test:integration       # Integration test saja
npm run build                  # Compile TypeScript ke dist/
npx prisma migrate deploy      # Terapkan migrasi DB
npx prisma generate            # Regenerate Prisma client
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
- `docs/notification-integration-guide.md` — pedoman integrasi notifikasi WhatsApp untuk aplikasi lain
- `docs/docker-deployment.md` — deployment di VPS dengan Docker
- `docs/data-migration.md` — catatan migrasi skema Prisma
- `docs/technical-architecture.md` — arsitektur teknis detail
- `CHANGELOG.md` — riwayat perubahan fungsional
