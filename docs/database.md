# Database new-reminder

## Overview

PostgreSQL is accessed through Prisma; the authoritative schema is `prisma/schema.prisma` and SQL migrations are in `prisma/migrations/`. Infrastructure follows the operator environment; this guide targets PostgreSQL 16. Redis supplies queues, throttling and coordination, not persistent business state.

## Entity relationship diagram

```mermaid
erDiagram
    User {
        string phone PK
        string name
        string role
        boolean is_active
        boolean deactivated_by_menara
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
        datetime deleted_at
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
        string date PK
        string reminder_id PK
        datetime created_at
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
        boolean is_active
        string menara_pegawai_id FK,UK
        datetime created_at
        datetime updated_at
    }

    AdminRefreshToken {
        string id PK
        string admin_user_id
        string token_hash
        string family_id
        datetime expires_at
        datetime session_expires_at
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
        string app_code
        string app_label
        string default_callback_url
        string webhook_secret_enc
        datetime webhook_secret_updated_at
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

| Table | Model | Purpose |
|---|---|---|
| `users` | `User` | Registered employees: phone PK (`628...`), `contact_trust` (`cold` \| `verified`) and `verified_at` for the trust gate, user-specific reminders, working days (0–6, Sunday–Saturday), follow-up limit and default times 07:25/16:05. `menara_pegawai_id` (unique, FK to `menara_pegawai`) is set only for users synced from Menara; one whose number went to someone else has `no-number:<menara id>` as phone and is never active. |
| `menara_pegawai` | `MenaraPegawai` | Roster of all Menara pegawai (id from Menara, NIP, name, unit, position, status, tombstone, raw phone), filled by the Menara sync whether or not a phone exists. |
| `reminder_definitions` | `ReminderDefinition` | Generic reminder schedule (`once`/`weekly`/`monthly`, `once_date`, `monthly_day_rule`, `days`), `scope` (`organization` \| `personal`), `owner_phone` (FK to `users.phone` for personal reminders), `bot_id` (FK to `whatsapp_bots.id`, sending bot), `unanswered_streak` / `auto_paused_at` (personal auto-pause tracking), `ack_mode`/`ack_keywords`, `followup_strategy`/`followup_interval_minutes`/`followup_intervals`, optional `followup_template`/`confirmed_template`, exception flags (`respect_holidays`, `respect_working_days`, `respect_mute`), `all_active`/`custom` target, and nullable `deleted_at` (hidden from live reads when set; history kept). |
| `reminder_participants` | `ReminderParticipant` | Custom participants; composite reminder/phone PK. |
| `reminder_deliveries` | `ReminderDelivery` | INITIAL/FOLLOWUP delivery audit, outbound `wa_message_id` (for quote-reply matching), `bot_id` (FK to `whatsapp_bots.id`, persisted sender for this occurrence), and QUEUED/SENT/FAILED/SKIPPED/EXPIRED status. |
| `sent_message_log` | `SentMessageLog` | Send deduplication by deterministic idempotency key. |
| `attendance_log` | `AttendanceLog` | Legacy morning/evening confirmation table (backfilled into `reminder_completion`; runtime reads/writes consolidated onto `reminder_completion`). |
| `reminder_completion` | `ReminderCompletion` | Canonical completion table by reminder/date/phone, stopping follow-ups. |
| `flow_state` | `FlowState` | Conversation state by phone; JSON data follows kind. |
| `pending_reminder_context` | `PendingReminderContext` | Multiple pending contexts with `wa_message_id` for quote-reply priority and LIFO (`updated_at DESC`) natural reply routing. |
| `auto_resend_state` | `AutoResendState` | Follow-up state and next slot; phone/date/reminder PK. |
| `leave_requests` | `LeaveRequest` | Time-bounded employee Mute windows (`source`: `self_service` \| `menara_sync` \| `admin`) and status. |
| `holidays` | `Holiday` | National/manual holidays and cuti bersama. Preferred load path is `bun run holidays:seed`; HTTP sync (`HOLIDAY_SYNC_ENABLED`) is off by default because the old `libur.deno.dev` host no longer resolves. |
| `rate_limit` | `RateLimit` | Inbound rate-limit records; runtime limiting also uses Redis. |
| `settings` | `Setting` | Runtime key/value configuration, including live operational settings under the `ops.*` key prefix (coordinated across roles via Redis cache invalidation). |
| `admin_users` | `AdminUser` | Admin accounts with unique email, optional Argon2 hash and optional unique Menara link. Linked employees cannot be hard-deleted. |
| `admin_refresh_tokens` | `AdminRefreshToken` | Token hashes, families, rotation and replay detection. SSO families expire 12 hours after login, including rotated access tokens. |
| `api_keys` | `ApiKey` | Per-application API key profiles: key hashes, prefixes, scopes, `app_code`, `app_label`, `default_callback_url`, AES-256-GCM encrypted `webhook_secret_enc`, `webhook_secret_updated_at`, and revocation. |
| `admin_audit_logs` | `AdminAuditLog` | Actor/action/target/metadata audit. |
| `notifications` | `Notification` | Multi-app transactional notifications (`message` is a placeholder for `sensitive` ones), optional `topic`, status, queue ID, callback attempts/errors, `created_by_api_key_id`, and actor-scoped idempotency. |
| `whatsapp_auth_state` | `WhatsappAuthState` | Sensitive Baileys sessions; session ID/key PK and TEXT data. |
| `whatsapp_bots` | `WhatsappBot` | Named WhatsApp sender accounts (`id`, `name`, unique `session_id`, unique normalized `phone` once paired, administrative `status`: `pending_pairing` \| `active` \| `disabled`, `paired_at`). The single-account upgrade adopts the existing session as `bot_default` without re-pairing. |
| `whatsapp_sender_config` | `WhatsappSenderConfig` | Singleton configuration (`id = 'default'`) referencing the sole `primary_bot_id` (FK to `whatsapp_bots.id`). |
| `user_bot_trust` | `UserBotTrust` | Per-bot employee verification (`(phone, bot_id)` PK, `contact_trust`: `cold` \| `verified`, `verified_at`). Migration copies existing verified users to `bot_default` only; additional bots start cold. |

The schema and migrations define complete primary keys, uniqueness and indexes. The diagram does not express every SQL constraint.

## Enums

`ReminderDeliveryKind`: INITIAL/FOLLOWUP. `ReminderDeliveryStatus`: QUEUED/SENT/FAILED/SKIPPED/EXPIRED. `NotificationStatus`: QUEUED/SENT/FAILED/EXPIRED. `ContactTrust`: cold/verified. `MuteSource`: self_service/menara_sync/admin. `WhatsappBotStatus`: pending_pairing/active/disabled. Callback status and target values follow the domain source.

## Indexing strategy

Operational indexes include `reminder_deliveries(phone, date, reminder_id)` and `(status, created_at)`, `reminder_participants(phone)`, `leave_requests(phone, status, start_date, end_date)` and `(phone, source, status)`, `admin_refresh_tokens(admin_user_id)` and `(token_hash)`, `api_keys(key_prefix)`, `admin_audit_logs(created_at)`, and `rate_limit(phone, timestamp)`.

A partial unique index guards scheduled initial delivery per phone/date/reminder; test slots and failed rows are excluded. Notification idempotency uses `(created_by_api_key_id, idempotency_key)`; migration SQL also handles null scope. Pending context and auth sessions have composite primary keys.

## Migrations

The chronological migration list and purposes are in [migrations](migrations.md#current-migration-history). From the root, `bun run prisma:migrate` applies the existing workflow; `bunx prisma migrate dev --name <change_name>` creates a local migration and `bun run prisma:generate` regenerates the client. See that guide for the guarded development reset.

`schema.prisma` must match the migrated database. CI runs `prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code` after `migrate deploy` and fails on drift. Partial unique indexes that Prisma cannot express remain in SQL migrations and are not reported by that diff.

## Seeding

Create an initial administrator with `bun run web:bootstrap-admin -- <email> '<password>'`; import users with `bun run users:import -- <local-csv>`. Employee CSVs do not enter git. An empty schema has no mandatory ETL.

## Data access rules

Use the Prisma singleton in `packages/domain/src/infra/prisma.ts` and domain repositories/facades, not a new client in each module. API mappers expose camelCase; snake_case database names are not the public contract.

Preserve transactions and domain flows for completion, delivery, idempotency, pending context and auth state. Do not reset the schema or delete sessions during ordinary rebuilds. Use server-side filtering and pagination for growing operational tables.

## Migration notes

WhatsApp sessions moved from the auth directory to `whatsapp_auth_state`; `BAILEYS_AUTH_DIR` is legacy. Database backups preserve sessions. Idempotency scope and scheduled-delivery uniqueness are real SQL migration changes; deploy matching client and schema together.
