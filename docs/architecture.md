# Arsitektur new-reminder

## Prinsip

State bisnis dan sesi WhatsApp persisten di PostgreSQL; antrean/throttle/koordinasi di Redis. Role web tidak memiliki koneksi Baileys; scheduler mengantrekan dan worker mengirim. Domain dan integrasi dibatasi interface/adapters/repositories; root src adalah symlink, bukan implementasi kedua.

## Tech stack

| Lapisan | Teknologi ter-resolve | Sumber |
|---|---|---|
| Package manager | pnpm 12.6.0 | packageManager + dokumen pertama lock |
| Backend | Fastify 5.11.0, Prisma 6.19.3, BullMQ 5.81.3, Baileys 7.0.0-rc14 | Dokumen runtime kedua pnpm-lock.yaml |
| Dashboard | React 19.2.8, Vite 8.2.0, TanStack Start | Lock runtime dan apps/web/package.json |
| Infrastruktur | PostgreSQL/Redis eksternal | DATABASE_URL/REDIS_URL dan compose |

## System context

```mermaid
flowchart LR
  Pegawai --> WhatsApp
  Admin --> Web[Dashboard SPA]
  Web --> API[Fastify role web]
  Scheduler[Scheduler leader] --> Redis[Redis BullMQ/throttle]
  Redis --> Worker[Worker Baileys]
  Worker --> WhatsApp
  WhatsApp --> Worker
  API --> PostgreSQL
  Scheduler --> PostgreSQL
  Worker --> PostgreSQL
  Worker --> Callback[Callback HTTP tervalidasi]
```

Pegawai menerima reminder dan menjawab konfirmasi WhatsApp. Admin memakai dashboard/commands. Integrasi eksternal dapat mengirim notifikasi untuk pengguna terdaftar dan menerima callback bertanda HMAC.

## Struktur dan lapisan

| Lokasi | Tanggung jawab |
|---|---|
| apps/api/src/main.ts | Wiring proses berdasarkan REMINDER_ROLE |
| apps/api/src/domain | Config, interfaces, services, repositories, modules, queues/workers dan adapters |
| apps/web/src/routes | Routes file-based SPA |
| apps/web/src/queries | Server state TanStack Query |
| packages/shared | Konstanta bersama |
| prisma/schema.prisma + migrations | Kontrak database dan perubahan schema |
| test dan apps/web/src | Test Node domain/integrasi dan test Vitest frontend |

Build statis dashboard di apps/web/.output/public dilayani Fastify, atau WEB_DASHBOARD_STATIC_DIR. Jangan edit routeTree.gen.ts manual atau mengubah symlink src.

## Aliran request

1. Tick scheduler mengambil menit yang perlu diproses dan memeriksa eligibility reminder/user, hari kerja/libur/cuti.
2. Buat delivery QUEUED dan enqueue job idempotent di reminder-outbound. Unique partial database menjadi pagar pengiriman scheduled; test ad-hoc dikecualikan.
3. Worker memeriksa SLA, suppression, idempotensi dan throttle Redis sebelum Baileys send.
4. Update SENT/FAILED/SKIPPED/EXPIRED secara terlihat; follow-up memakai interval Fibonacci dan batas user/reminder.
5. Quick reply dipetakan melalui pending reminder context ke completion/attendance; konfirmasi menghentikan follow-up.
6. Notifikasi ad-hoc memakai notification-outbound, status persisten dan mapping messageId sementara di Redis.
7. Ack 463 mengonsumsi mapping sekali, memblokir outreach, merekonsiliasi SENT ke FAILED dan menjadwalkan callback. Pesan masuk membuka blokir.
8. Web membaca state dan memicu mutasi melalui REST. Cookie/CSRF atau API-key scope diterapkan sesuai route.

## Model keamanan

JWT access cookie, opaque refresh berotasi/hash, CSRF double-submit dan API key berscope. Callback URL menjalani SSRF guard saat diterima dan sebelum dikirim worker; callback ditandatangani raw-body HMAC. Sesi Baileys di PostgreSQL tetap kredensial sensitif. Jangan log PII/isi WhatsApp/token/pairing.

## Integrasi eksternal

WhatsApp/Baileys dapat putus atau menolak outreach; readiness dan rekonsiliasi bukan jaminan delivery. Kalender libur disinkronkan melalui API eksternal; Sentry opsional. PostgreSQL dan Redis harus tersedia terpisah dari compose aplikasi. Callback gagal dicatat dan diretry sesuai konfigurasi.

## Design decisions

- BullMQ mempertahankan antrean lintas restart dan menyediakan retry/penundaan; state proses/timer bukan sumber state bisnis.
- Pemisahan scheduler/worker/web membatasi ownership; hanya satu worker memiliki satu akun/session WhatsApp.
- Prisma memusatkan schema/query bertipe dan migrasi yang dapat ditinjau.
- Follow-up Fibonacci menambah jeda sambil tetap dibatasi aturan eligibility/SLA/maxFollowups.
- State auth PostgreSQL menghindari ketergantungan folder auth legacy.

Keputusan formal existing tetap [ADR 0001](decisions/0001-record-architecture-decisions.md), tanpa mengubah isinya.

## Pengecualian

Discovery/status worker dapat mengembalikan pairing sensitif; hak route aktual harus diperiksa sebelum membuat integrasi. Dashboard merupakan SPA, bukan implementasi server functions/API routes TanStack generik.
