# Database new-reminder

## Overview

PostgreSQL melalui Prisma; schema authoritative di prisma/schema.prisma dan SQL prisma/migrations. Infrastruktur mengikuti environment operator (panduan menargetkan PostgreSQL 16). Redis digunakan antrean/throttle/koordinasi, bukan pengganti state persisten.

## Entity relationship diagram

```mermaid
erDiagram
    User {
        string phone PK
        string name
        string role
        boolean is_active
        string reminder_pagi
        string reminder_sore
        boolean uses_default_pagi
        boolean uses_default_sore
        json hari_kerja
        int max_followups
        datetime created_at
        datetime updated_at
    }

    ReminderDefinition {
        string id PK
        string title
        string time
        json days
        string message_template
        string target
        int max_followups
        boolean is_active
        datetime created_at
        datetime updated_at
    }

    ReminderParticipant {
        string reminder_id PK
        string phone PK
        string created_by_admin_id
        datetime created_at
    }

    ReminderDelivery {
        string id PK
        string phone
        string date
        string reminder_id
        string kind
        int followup_seq
        string slot_time
        string status
        string bull_job_id
        string last_error
        string skip_reason
        datetime sent_at
        datetime created_at
        datetime updated_at
    }

    SentMessageLog {
        string idempotency_key PK
        datetime created_at
    }

    AttendanceLog {
        string phone PK
        string date PK
        string type PK
        datetime confirmed_at
        string method
        datetime created_at
    }

    ReminderCompletion {
        string phone PK
        string date PK
        string reminder_id PK
        datetime confirmed_at
        string method
        datetime created_at
    }

    FlowState {
        string phone PK
        string kind
        json data
        datetime updated_at
    }

    PendingReminderContext {
        string phone PK
        string date
        string reminder_id
        datetime updated_at
    }

    AutoResendState {
        string phone PK
        string date PK
        string reminder_id PK
        int followup_count
        int max_followups
        datetime next_run_at
        string name
        string reminder_title
        datetime updated_at
    }

    LeaveRequest {
        bigint id PK
        string phone
        string start_date
        string end_date
        string reason
        string status
        datetime created_at
        datetime updated_at
    }

    Holiday {
        string date PK
        string name
        boolean is_national
        datetime created_at
    }

    RateLimit {
        bigint id PK
        string phone
        datetime timestamp
    }

    Setting {
        string key PK
        string value
        datetime updated_at
    }

    AdminUser {
        string id PK
        string email
        string password_hash
        datetime created_at
        datetime updated_at
    }

    AdminRefreshToken {
        string id PK
        string admin_user_id
        string token_hash
        string family_id
        datetime expires_at
        datetime rotated_at
        datetime revoked_at
        datetime created_at
        string user_agent_hash
        string ip_hash
    }

    ApiKey {
        string id PK
        string name
        string key_prefix
        string key_hash
        json scopes
        datetime revoked_at
        string created_by_admin_id
        datetime created_at
    }

    AdminAuditLog {
        string id PK
        string actor_admin_id
        string actor_api_key_id
        string action
        string target_type
        string target_id
        json metadata
        datetime created_at
    }

    User ||--o{ ReminderDelivery : "phone"
    User ||--o{ AttendanceLog : "phone"
    User ||--o{ ReminderCompletion : "phone"
    User ||--o{ FlowState : "phone"
    User ||--o{ PendingReminderContext : "phone"
    User ||--o{ AutoResendState : "phone"
    User ||--o{ LeaveRequest : "phone"
    User ||--o{ RateLimit : "phone"
    ReminderDefinition ||--o{ ReminderDelivery : "reminder_id"
    ReminderDefinition ||--o{ ReminderParticipant : "reminder_id"
    ReminderDefinition ||--o{ ReminderCompletion : "reminder_id"
    AdminUser ||--o{ AdminRefreshToken : "admin_user_id"
    AdminUser ||--o{ ApiKey : "created_by_admin_id"
    AdminUser ||--o{ AdminAuditLog : "actor_admin_id"
    ApiKey ||--o{ AdminAuditLog : "actor_api_key_id"
```

## Tables

| Tabel                      | Model                    | Keterangan                                                                                                                                                                                     |
| -------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                    | `User`                   | Pegawai terdaftar: nomor PK, reminder per user, hariKerja array 0–6 (Minggu–Sabtu), maxFollowups; default 07:25/16:05. |
| `reminder_definitions`     | `ReminderDefinition`     | Definisi jadwal, hari dan target all_active/custom/team; teamId menautkan tim. |
| `reminder_participants`    | `ReminderParticipant`    | Peserta custom; PK reminder_id/phone. |
| `reminder_deliveries`      | `ReminderDelivery`       | Audit percobaan delivery INITIAL/FOLLOWUP dan status QUEUED/SENT/FAILED/SKIPPED/EXPIRED. |
| `sent_message_log`         | `SentMessageLog`         | Dedup kirim dengan idempotency key deterministik. |
| `attendance_log`           | `AttendanceLog`          | Konfirmasi pagi/sore; PK phone/date/type. |
| `reminder_completion`      | `ReminderCompletion`     | Completion per reminder/tanggal/nomor untuk menghentikan follow-up. |
| `flow_state`               | `FlowState`              | State percakapan per nomor; JSON data mengikuti kind. |
| `pending_reminder_context` | `PendingReminderContext` | Pending context multi-baris; PK phone/date/reminder_id untuk routing quick reply. |
| `auto_resend_state`        | `AutoResendState`        | State follow-up dan next slot; PK phone/date/reminder_id. |
| `leave_requests`           | `LeaveRequest`           | Cuti pegawai dan status yang menentukan eligibility. |
| `holidays`                 | `Holiday`                | Tanggal libur nasional/manual; sumber sinkronisasi libur.deno.dev. |
| `rate_limit`               | `RateLimit`              | Catatan rate-limit pesan masuk; runtime limiter juga memakai Redis sesuai implementasi. |
| `settings`                 | `Setting`                | Konfigurasi runtime key/value. |
| `admin_users`              | `AdminUser`              | Akun admin email unik dengan hash Argon2. |
| `admin_refresh_tokens`     | `AdminRefreshToken`      | Refresh token hash, family/rotation/replay detection. |
| `api_keys`                 | `ApiKey`                 | API key hash/prefix/scopes/revocation. |
| `admin_audit_logs`         | `AdminAuditLog`          | Jejak audit actor/action/target/metadata. |
| `teams`                    | `Team`                   | Tim kerja; id PK dan nama. |
| `team_members`             | `TeamMember`             | Anggota tim; PK team_id/phone, indeks phone. |
| `notifications`            | `Notification`           | Notifikasi ad-hoc, status, queue id, callback attempts/error dan actor-scoped idempotency. |
| `whatsapp_auth_state`      | `WhatsappAuthState`      | Sesi Baileys; PK session_id/key dan data TEXT sensitif. |

PK, unique dan indeks lengkap mengikuti schema/migrations; jangan mengandalkan diagram untuk constraint SQL yang tidak dapat diekspresikan Prisma.

## Enums

ReminderDeliveryKind: INITIAL/FOLLOWUP. ReminderDeliveryStatus: QUEUED/SENT/FAILED/SKIPPED/EXPIRED. NotificationStatus: QUEUED/SENT/FAILED/EXPIRED. Status callback dan nilai target mengikuti source domain.

## Indexing strategy

| Tabel                   | Field indeks                          | Tujuan                                                            |
| ----------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `reminder_deliveries`   | `(phone, date, reminder_id)`            | Query operasional/filter sesuai schema |
| `reminder_deliveries`   | `(status, created_at)`                  | Query operasional/filter sesuai schema |
| `reminder_participants` | `phone`                                 | Query operasional/filter sesuai schema |
| `leave_requests`        | `(phone, status, start_date, end_date)` | Query operasional/filter sesuai schema |
| `admin_refresh_tokens`  | `admin_user_id`                         | Query operasional/filter sesuai schema |
| `admin_refresh_tokens`  | `token_hash`                            | Query operasional/filter sesuai schema |
| `api_keys`              | `key_prefix`                            | Query operasional/filter sesuai schema |
| `admin_audit_logs`      | `created_at`                            | Query operasional/filter sesuai schema |
| `rate_limit`            | `(phone, timestamp)`                    | Query operasional/filter sesuai schema |

Unique partial scheduled delivery: phone/date/reminder_id saat kind=INITIAL dan slot_time bukan test. Idempotency notifikasi memakai created_by_api_key_id/idempotency_key; SQL migrasi juga menjaga scope null. PK pending context dan auth session bersifat gabungan.

## Migrations

| Migrasi | Tujuan |
|---|---|
| `20250430100000_baseline`                      | Baseline — memetakan seluruh tabel operasional yang sudah ada (`users`, `reminder_definitions`, `reminder_completion`, `flow_state`, dll.) |
| `20250430110000_reminder_deliveries`           | Tabel baru `reminder_deliveries` untuk audit status pengiriman outbound                                                                    |
| `20260502120000_reminder_operations_dashboard` | Admin users, refresh tokens, API keys, audit log, `reminder_participants` (target `custom`)                                                |
| `20260515120000_work_teams`                    | Tabel `teams` + `team_members` — tim kerja dengan anggota per phone                                                                        |
| `20260515130000_pending_multi_row`             | `pending_reminder_context` multi-baris per telepon                                                                                         |
| `20260620120000_notifications`                 | Tabel `notifications` untuk layanan notifikasi WhatsApp ad-hoc (status, idempotency, webhook callback)                                     |
| `20260623100000_notif_idem_actor_scope`        | Idempotency per-principal: ganti unique global `idempotency_key` → composite unique `(created_by_api_key_id, idempotency_key)` (hardening IDOR) |
| `20260623110000_whatsapp_auth_state`           | Tabel `whatsapp_auth_state` — sesi Baileys dipindah dari auth-dir file ke Postgres                                                         |
| `20260822120000_reminder_delivery_unique_scheduled` | Unique constraint pengiriman `scheduled` (remediasi audit 2026-08-22)                                                                 |
| `20261022090000_reminder_delivery_unique_scheduled_excl_failed` | Unique index pengiriman `scheduled` tidak lagi mencakup row `FAILED`, agar dispatch awal yang di-rollback bisa dicoba lagi (#11) |

Dari root: `bun run prisma:migrate` menerapkan migrasi existing; `bunx prisma migrate dev --name nama_perubahan` membuat migrasi lokal; `bun run prisma:generate` meregenerasi client. Panduan rinci termasuk reset development dan backfill di [migrations.md](migrations.md).

`schema.prisma` wajib sama dengan DB hasil migrasi. CI menjalankan `prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code` setelah `migrate deploy` dan gagal bila ada drift. Index parsial yang tidak bisa ditulis di Prisma (unique `reminder_deliveries` per jadwal) tetap hanya ada di migrasi; `migrate diff` tidak melaporkannya.

## Seeding

Buat admin awal dengan `bun run web:bootstrap-admin -- <email> '<password>'`; impor pengguna dengan `bun run users:import -- <csv-lokal>`. CSV pegawai tidak masuk git. Tidak ada ETL wajib untuk memulai schema kosong.

## Aturan akses data

Gunakan singleton Prisma di apps/api/src/domain/infra/prisma.ts dan repository/facade domain, bukan PrismaClient baru di setiap modul. Respons API memakai camelCase melalui mapper; nama database snake_case bukan kontrak publik.

Pastikan completion/delivery/idempotency/pending context dan auth state ditulis sesuai transaksi/alur domain. Jangan mereset schema atau menghapus sesi pada rebuild biasa. Filter/pagination server diperlukan untuk tabel operasional yang tumbuh.

## Migration notes

Sesi WhatsApp telah berpindah dari auth-dir ke whatsapp_auth_state. BAILEYS_AUTH_DIR tetap legacy; backup database menjaga sesi. Pemisahan scope idempotency dan unique scheduled delivery adalah perubahan nyata pada SQL migrations; deploy client/schema yang cocok bersama.
