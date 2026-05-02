# Reminder Operations Dashboard Design

## Tujuan

Membangun web sederhana untuk mengelola operasional reminder WhatsApp. Dashboard ini dipakai admin untuk melihat reminder yang berjalan/akan berjalan, membuat dan mengubah reminder, mengelola peserta per reminder, serta memantau status pengiriman.

## Keputusan Utama

- Web berjalan dalam codebase yang sama dengan role baru `REMINDER_ROLE=web`.
- Proses `web` tidak menjalankan Baileys, scheduler, atau BullMQ worker.
- Backend web/API menggunakan Fastify.
- Frontend dashboard menggunakan React + Vite sebagai static build yang disajikan dari role `web`.
- Dashboard memakai email/password dengan JWT di cookie `HttpOnly Secure`.
- Refresh token memakai rotating token dengan hash server-side.
- MFA tidak masuk scope MVP.
- Integrasi server-to-server tetap memakai API key, bukan JWT dashboard.

## Scope MVP

Dashboard MVP mencakup:

- Login admin.
- Overview reminder aktif, nonaktif, dan delivery hari ini.
- Daftar reminder dengan filter status.
- Form tambah, edit, dan nonaktifkan reminder.
- Manajemen peserta reminder khusus.
- Daftar user/nomor dengan tambah dan edit dasar.
- Timeline reminder hari ini/besok.
- Riwayat pengiriman dengan filter tanggal, reminder, status, dan user.
- Preview pesan dari template reminder.
- Kirim test reminder ke nomor admin atau nomor pilihan.
- Audit log minimal untuk perubahan reminder, peserta, user, dan API key.

Di luar scope MVP:

- MFA.
- OAuth untuk integrasi.
- Multi-channel selain WhatsApp.
- Dashboard analytics kompleks.
- Hard delete reminder yang sudah punya riwayat pengiriman.

## Runtime Architecture

```mermaid
flowchart TB
  subgraph webProc [REMINDER_ROLE_web]
    Dashboard[React_Vite_dashboard]
    Api[Fastify_API]
    Health[health_metrics]
  end
  subgraph schedulerProc [REMINDER_ROLE_scheduler]
    Cron[cron_enqueue]
  end
  subgraph workerProc [REMINDER_ROLE_worker]
    QueueWorker[BullMQ_worker]
    Baileys[Baileys]
  end
  PG[(PostgreSQL)]
  RD[(Redis)]
  Dashboard --> Api
  Api --> PG
  Api --> RD
  Cron --> RD
  QueueWorker --> RD
  QueueWorker --> PG
  QueueWorker --> Baileys
```

`web` readiness hanya memeriksa DB dan Redis. WhatsApp readiness tetap khusus `worker`/`all`.

## Data Model

Model existing yang dipakai:

- `User`: sumber nomor, nama, role, status aktif, preferensi dasar.
- `ReminderDefinition`: konfigurasi reminder.
- `ReminderDelivery`: audit pengiriman.
- `ReminderCompletion`: konfirmasi reminder.

Model baru yang disarankan:

### `ReminderParticipant`

Relasi peserta khusus per reminder.

Fields:

- `reminderId`: string, relasi ke `ReminderDefinition.id`.
- `phone`: string, relasi ke `User.phone`.
- `createdAt`: DateTime.
- `createdByAdminId`: string nullable, relasi ke `AdminUser.id`.

Primary key: `[reminderId, phone]`.

### `AdminUser`

Fields:

- `id`: string.
- `email`: string unik.
- `passwordHash`: string.
- `createdAt`: DateTime.
- `updatedAt`: DateTime.

### `AdminRefreshToken`

Fields:

- `id`: string.
- `adminUserId`: string.
- `tokenHash`: string.
- `familyId`: string.
- `expiresAt`: DateTime.
- `rotatedAt`: DateTime nullable.
- `revokedAt`: DateTime nullable.
- `createdAt`: DateTime.
- `userAgentHash`: string nullable.
- `ipHash`: string nullable.

### `ApiKey`

Fields:

- `id`: string.
- `name`: string.
- `keyPrefix`: string.
- `keyHash`: string.
- `scopes`: JSON.
- `revokedAt`: DateTime nullable.
- `createdByAdminId`: string nullable.
- `createdAt`: DateTime.

### `AdminAuditLog`

Fields:

- `id`: string.
- `actorAdminId`: string nullable.
- `actorApiKeyId`: string nullable.
- `action`: string.
- `targetType`: string.
- `targetId`: string nullable.
- `metadata`: JSON.
- `createdAt`: DateTime.

## Reminder Target Rules

`ReminderDefinition.target` mendukung minimal dua nilai:

- `all_active`: target semua user aktif yang eligible.
- `custom`: target hanya user yang ada di `ReminderParticipant` untuk reminder tersebut.

Scheduler tetap menerapkan eligibility existing setelah target diselesaikan. Jika reminder `custom` tidak memiliki peserta, dashboard menampilkan warning dan scheduler tidak mengirim.

## API MVP

Auth:

- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`

Reminder:

- `GET /api/v1/reminders`
- `POST /api/v1/reminders`
- `GET /api/v1/reminders/:id`
- `PATCH /api/v1/reminders/:id`
- `PATCH /api/v1/reminders/:id/active`
- `GET /api/v1/reminders/:id/participants`
- `POST /api/v1/reminders/:id/participants`
- `DELETE /api/v1/reminders/:id/participants/:phone`
- `POST /api/v1/reminders/:id/test`

User:

- `GET /api/v1/users`
- `POST /api/v1/users`
- `PATCH /api/v1/users/:phone`

Monitoring:

- `GET /api/v1/schedule/today`
- `GET /api/v1/deliveries`
- `GET /api/v1/audit-logs`

API keys:

- `GET /api/v1/api-keys`
- `POST /api/v1/api-keys`
- `POST /api/v1/api-keys/:id/revoke`

## UI MVP

Pages:

- Overview: summary reminder aktif, delivery hari ini, failure terbaru.
- Reminders: list dan form CRUD.
- Reminder Detail: konfigurasi, peserta, preview pesan, test send.
- Users: list/search/tambah/edit user.
- Deliveries: filter dan status pengiriman.
- Settings: API key management.

## Security

- JWT access token pendek di cookie `HttpOnly Secure SameSite`.
- Refresh token rotating dengan hash server-side dan reuse detection.
- CSRF token untuk mutasi browser.
- Rate limit login dan API key auth memakai Redis.
- API key hanya untuk integrasi server-to-server.
- Jangan log token, API key penuh, atau body pesan sensitif.
- Reminder delete di MVP berupa deactivate agar audit dan delivery history tetap konsisten.

## Testing Plan

- Unit test auth JWT, refresh rotation, API key verification, dan CSRF helper.
- Unit test reminder target resolver untuk `all_active` dan `custom`.
- Integration test login, CRUD reminder, add/remove participant, list deliveries.
- Type check dengan `npm run lint`.

