# Dokumentasi Teknis — new-reminder

**new-reminder** adalah bot WhatsApp berbasis [Baileys](https://github.com/WhiskeySockets/Baileys) untuk reminder kegiatan pegawai. Aplikasi berjalan sebagai **monolith Node.js** yang dapat dipecah menjadi **scheduler** (enqueue + health), **worker** (WhatsApp + konsumer antrian), atau **web** (dashboard REST + SPA tanpa Baileys) lewat variabel `REMINDER_ROLE` dan antrian **BullMQ** di **Redis**.

---

## 1. Arsitektur tingkat tinggi

Proyek ini bukan Clean Architecture penuh, tetapi mengikuti **lapisan yang jelas** dengan sedikit **Ports & Adapters**:

- **Transport / interface**: parsing perintah WhatsApp, tipe pesan masuk.
- **Modul orkestrasi**: koneksi Baileys, scheduler waktu, hubungan dengan antrian.
- **Domain services**: eligibility reminder, template follow-up, quick reply (logika tanpa transport).
- **Akses data**: repositori Prisma per agregat + **facade** `src/db/database.ts`.
- **Infra**: Prisma, Redis, throttle outbound.
- **Adapter**: `MessagingPort` + implementasi Baileys.

Secara deployment, ini **monolith modular** dengan opsi **split process** (scheduler vs worker) yang tetap memakai **satu basis kode** dan **satu entry point** `src/index.ts`.

```mermaid
flowchart TB
  subgraph transport [Transport]
    Baileys[Baileys WASocket]
    Health[HTTP health metrics]
  end
  subgraph app [Application]
    MsgCtrl[message.controller]
    Sched[scheduler]
    Queue[reminder-queue BullMQ]
    Handler[handler re-export]
  end
  subgraph domain [Domain]
    Elig[reminder-eligibility.service]
    Follow[followup-message.service]
    Quick[quick-reply.service]
  end
  subgraph data [Data]
    DBF[db/database facade]
    Repos[repositories]
    Prisma[(Prisma PostgreSQL)]
  end
  subgraph infra [Infra]
    Redis[(Redis)]
  end
  Baileys --> MsgCtrl
  MsgCtrl --> DBF
  MsgCtrl --> Sched
  Sched --> Queue
  Queue --> Baileys
  Sched --> Elig
  Queue --> DBF
  DBF --> Repos --> Prisma
  Queue --> Redis
  Sched --> Redis
  Health --> Prisma
  Health --> Redis
```



---

## 2. Tech stack & dependensi utama


| Kategori           | Pilihan                     | Keterangan                                                |
| ------------------ | --------------------------- | --------------------------------------------------------- |
| Runtime            | Node.js                     | `type: commonjs`; dev/run via **tsx**                     |
| Bahasa             | TypeScript                  | `tsc` untuk build                                         |
| Database           | **PostgreSQL**              | `prisma/schema.prisma`                                    |
| ORM                | **Prisma 6**                | `@prisma/client`, migrasi di `prisma/migrations/`         |
| Antrian pekerjaan  | **BullMQ**                  | Outbound reminder: `src/queues/reminder-queue.ts`         |
| Cache / broker     | **Redis**                   | `**REDIS_URL` wajib** untuk BullMQ — `src/infra/redis.ts` |
| WhatsApp           | **@whiskeysockets/baileys** | Client di `src/modules/whatsapp.ts`                       |
| Logging            | **pino**                    | `src/logger.ts`                                           |
| Metrik             | **prom-client**             | Endpoint `/metrics` di `src/index.ts`                     |
| Konfigurasi        | **dotenv**                  | `src/config/env.ts`                                       |
| Error HTTP helpers | **@hapi/boom**              | Dipakai modul WhatsApp                                    |
| HTTP framework     | **fastify** + plugin        | REST API + SPA host di `REMINDER_ROLE=web`                |
| Auth               | **jsonwebtoken** + **argon2** | JWT access/refresh + argon2id password admin            |
| Error tracking     | **@sentry/node**            | Opsional, aktif via `SENTRY_DSN_WEB` di proses `web`     |
| Frontend           | **React** + **Vite**        | SPA dashboard di `dashboard/`                            |


> **Observabilitas:** `@sentry/node` dipakai opsional di proses `**web`** (`SENTRY_DSN_WEB`) dan dapat diaktifkan di peran lain sesuai kebutuhan.

Skrip berguna (dari `package.json`):


| Skrip                       | Fungsi                                                                  |
| --------------------------- | ----------------------------------------------------------------------- |
| `npm run dev` / `start`     | Jalankan aplikasi (mode `all`)                                          |
| `start:scheduler`           | `REMINDER_ROLE=scheduler` — tanpa Baileys di readiness penuh            |
| `start:worker`              | `REMINDER_ROLE=worker` — WhatsApp + worker antrian                      |
| `start:web`                 | `REMINDER_ROLE=web` — Fastify dashboard + API (tanpa Baileys)           |
| `dev:dashboard`             | Vite dev server untuk SPA (proxy ke web role)                           |
| `dev:dashboard:stack`       | Jalankan `start:web` + `dev:dashboard` dalam satu proses                |
| `build:dashboard`           | Vite build SPA ke `dashboard/dist`                                      |
| `build`                     | Build dashboard + TypeScript ke `dist/`                                 |
| `web:bootstrap-admin`       | Buat akun admin web pertama                                             |
| `prisma:migrate`            | `prisma migrate deploy`                                                 |
| `prisma:generate`           | `prisma generate` — regenerate Prisma client                            |
| `users:import`              | `tsx src/scripts/import-users.ts`                                       |


---

## 3. Alur kerja inti

### 3.1 Bootstrap & peran proses

Entry: `src/index.ts`.

1. `**connect()**` DB Prisma via `db/database`.
2. Inisialisasi **Redis** (wajib jika pakai BullMQ).
3. **HTTP server** untuk `/health`, `/readyz`, `/livez`, `/metrics`.
4. Menurut `**env.REMINDER_ROLE`** (empat pilihan):
  - `**all**` (default): Baileys + `startReminderWorker` + `startScheduler` sekaligus.
  - `**scheduler**`: hanya `**startScheduler**` (tidak mengharuskan WhatsApp ready pada readiness).
  - `**worker**`: Baileys + `**startReminderWorker**` setelah `**onReady**`.
  - `**web**`: `**bootWebOnly()**` — Fastify di `src/web/server.ts` (REST `/api/v1/*`, cookie JWT admin, API key, CSRF untuk mutasi admin); readiness **PostgreSQL + Redis** saja (tanpa Baileys).

Session Baileys dibaca dari `BAILEYS_AUTH_DIR` (`.baileys_auth` secara default). Di Docker, path efektifnya adalah `/app/.baileys_auth`; path ini harus dipasang ke storage persisten dan hanya dimiliki oleh satu proses `worker`.

### 3.2 Alur pesan masuk (WhatsApp → database)

```mermaid
sequenceDiagram
  participant WA as Baileys
  participant Idx as index.ts
  participant H as handleMessage
  participant DB as database facade
  participant Sched as scheduler
  WA->>Idx: onMessage raw
  Idx->>H: handleMessage(IncomingMessage)
  H->>DB: rate limit flows users reminders
  H->>Sched: opsional sendReminder stopAutoResend
  H->>WA: reply via adapter
```



- Modul WhatsApp mendaftarkan handler: `index.ts` memanggil `wa.onMessage` → `**handleMessage**` dari `src/interfaces/whatsapp/message.controller.ts` (di-re-export lewat `src/modules/handler.ts`).
- Controller memakai `**db.***` untuk user, flow pendaftaran, izin/cuti, reminder definitions, dsb.
- Pengiriman teks keluar dari controller memakai `**baileysMessaging**` (`src/adapters/messaging/baileys.adapter.ts`) yang mengimplementasikan `**MessagingPort**`.

> **Autentikasi WhatsApp:** Perintah `#...` memakai **nomor WhatsApp** + `**db.isAdmin(phone)`**; tidak ada JWT di sisi WA. **Dashboard web** (`REMINDER_ROLE=web`) memakai **JWT access** + **refresh cookie** HttpOnly + **CSRF** untuk mutasi admin, serta **API key** untuk klien server.

### 3.3 Alur reminder keluar (waktu → antrian → WhatsApp)

1. `**startScheduler`** (`src/modules/scheduler.ts`) berjalan periodik menurut "menit" simulasi/nyata (`src/config/time.ts`).
2. Untuk menit yang relevan: cek libur (`db.isHoliday`), ambil user aktif, filter dengan `**userHasWorkingDay**` (`src/services/reminder-eligibility.service.ts`).
3. `**sendReminder**`: buat baris `**ReminderDelivery**` status `QUEUED`, lalu `**enqueueInitialReminder**` ke BullMQ.
4. **Worker** (`src/queues/reminder-queue.ts`): throttle per nomor, ambil definisi reminder, render template, kirim via `**wa`**, update status delivery (`SENT` / `FAILED` / `SKIPPED` / `EXPIRED`), idempotensi lewat `**SentMessageLog**` bila diperlukan.
5. Setelah reminder terkirim, `**onReminderSent**` (`src/modules/reminder-events.ts`) dapat memicu `**setPendingReminder**` untuk konteks quick reply.

### 3.4 Alur data "readiness"

`/readyz` dan `/health` memanggil `**checkReadiness**`: ping DB, ping Redis; **WhatsApp** hanya diwajibkan pada peran `**all`** / `**worker**` (peran `**scheduler**` dan `**web**` melewati cek WA).

---

## 4. Struktur folder (`src/`)


| Direktori / file          | Fungsi                                                                        |
| ------------------------- | ----------------------------------------------------------------------------- |
| `index.ts`                | Bootstrap, health HTTP, pemilihan peran `REMINDER_ROLE`, shutdown             |
| `config/`                 | `env`, `defaults`, `time` (waktu simulasi & jadwal)                           |
| `modules/`                | `whatsapp` (Baileys), `scheduler`, `handler` (re-export), `reminder-events`   |
| `interfaces/whatsapp/`    | `IncomingMessage`, `**message.controller**` (routing perintah `#...`)         |
| `adapters/messaging/`     | Port abstrak + adapter Baileys untuk kirim teks                               |
| `services/`               | Logika domain: eligibility, follow-up message, quick reply, holiday sync, user import |
| `repositories/`           | Satu file per concern tabel/agregat (17 file): user, reminder, delivery, participant, team, flow, pending, auto-resend, holiday, leave, rate-limit, sent-message, settings, admin-user, admin-refresh-token, admin-audit, api-key |
| `db/database.ts`          | **Facade** yang mengorkestrasi repositori + cache default jam dari `settings` |
| `db/types.ts`             | Tipe row/domain yang dipakai lintas lapisan                                   |
| `infra/`                  | `prisma.ts`, `redis.ts`, `outbound-throttle.ts`                               |
| `queues/`                 | Definisi antrian & worker BullMQ untuk pengiriman reminder                    |
| `utils/`                  | `messageBody.ts` untuk parse isi pesan                                        |
| `scripts/`                | Utilitas CLI, mis. import user, bootstrap admin web                           |
| `web/`                    | `server.ts` Fastify + `auth-helpers` untuk dashboard                          |
| `logger.ts`, `metrics.ts` | Logging & Prometheus                                                          |


Di luar `src/`: `prisma/` (schema + migrasi), `test/`, `docs/` (deployment & migrasi data), `docker-compose.yml`, `Dockerfile`.

---

## 5. Skema database (gambaran)

> **Konvensi:** Banyak field tanggal disimpan sebagai **string** (`date` `YYYY-MM-DD`) untuk keselarasan dengan logika bisnis harian; `**User.phone`** adalah **primary key** teks.

### 5.1 Entitas inti


| Model (tabel)                                   | Peran singkat                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **User** (`users`)                              | Pegawai: nomor HP PK, jadwal pagi/sore, hari kerja (JSON), `max_followups`, role                           |
| **ReminderDefinition** (`reminder_definitions`) | Definisi reminder: judul, jam, hari (JSON), template pesan, target (`all_active`/`team`/`custom`), aktif   |
| **Team** (`teams`)                              | Kelompok kerja bernama; direferensikan oleh `ReminderDefinition.team_id`                                    |
| **TeamMember** (`team_members`)                 | M:N antara `User` dan `Team` — composite PK `(team_id, phone)`, cascade saat user/tim dihapus              |
| **ReminderParticipant** (`reminder_participants`) | Nomor eksplisit untuk target `custom` — composite PK `(reminder_id, phone)`                              |
| **ReminderDelivery** (`reminder_deliveries`)    | Satu upaya kirim: jenis `INITIAL`/`FOLLOWUP`, status antrian, link opsional ke Bull job                    |
| **ReminderCompletion**                          | Konfirmasi selesai per `(phone, date, reminderId)`                                                          |
| **AttendanceLog**                               | Log kehadiran/aksi terkait absensi (composite id)                                                           |


### 5.2 Status & alur percakapan


| Model                      | Peran                                                    |
| -------------------------- | -------------------------------------------------------- |
| **FlowState**              | State mesin alur (mis. registrasi) per `phone`                                               |
| **PendingReminderContext** | Reminder yang menunggu balasan — composite PK `(phone, date, reminderId)`, FIFO per `created_at` |
| **AutoResendState**        | State follow-up otomatis per `(phone, date, reminderId)`                                     |


### 5.3 Operasional & admin


| Model                 | Peran                                                              |
| --------------------- | ------------------------------------------------------------------ |
| **LeaveRequest**      | Pengajuan izin/cuti                                                |
| **Holiday**           | Kalender libur                                                     |
| **RateLimit**         | Throttle aktivitas per nomor                                       |
| **Setting**           | Key-value global (mis. default jam reminder)                       |
| **SentMessageLog**    | Idempotensi pengiriman (`idempotency_key`)                         |
| **AdminUser**         | Akun admin dashboard web (argon2id password)                       |
| **AdminRefreshToken** | Refresh token dengan rotasi family-based & deteksi replay          |
| **ApiKey**            | API key programatik dengan scope `read`/`write`                    |
| **AdminAuditLog**     | Audit trail immutable untuk semua aksi admin dan API key           |


### 5.4 Relasi (ER ringkas)

```mermaid
erDiagram
  User ||--o{ ReminderDelivery : phone
  User ||--o{ TeamMember : phone
  Team ||--o{ TeamMember : team_id
  Team ||--o{ ReminderDefinition : team_id
  User {
    string phone PK
    string name
    string role
    boolean isActive
    string reminderPagi
    string reminderSore
    json hariKerja
  }
  ReminderDelivery {
    string id PK
    string phone FK
    string date
    string reminderId
    enum kind
    enum status
  }
  ReminderDefinition {
    string id PK
    string title
    string time
    json days
    string messageTemplate
    string target
    string teamId
  }
  Team {
    string id PK
    string name
  }
  TeamMember {
    string teamId PK
    string phone PK
  }
```



> **Tanpa FK eksplisit di Prisma:** `ReminderCompletion`, `AttendanceLog`, `FlowState`, `PendingReminderContext`, `AutoResendState`, `LeaveRequest`, `RateLimit` menghubungkan ke user lewat `**phone`** (dan kunci komposit lain) **tanpa** relasi `@relation` ke `User` di skema — integritas banyak mengandalkan aplikasi.

---

## 6. Referensi cepat berkas penting

- Konfigurasi lingkungan: `.env.example`, `src/config/env.ts`
- Panduan proyek singkat: `CLAUDE.md`, `README.md`
- Deployment: `docs/docker-deployment.md`
- Migrasi data: `docs/data-migration.md`

---
