# Database

new-reminder uses PostgreSQL 16 with Prisma as the ORM. All schema changes are managed through Prisma migrations in `prisma/migrations/`.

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
        string team_id
        int max_followups
        boolean is_active
        datetime created_at
        datetime updated_at
    }

    Team {
        string id PK
        string name
        datetime created_at
        datetime updated_at
    }

    TeamMember {
        string team_id PK
        string phone PK
        datetime created_at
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
    User ||--o{ TeamMember : "phone"
    ReminderDefinition ||--o{ ReminderDelivery : "reminder_id"
    ReminderDefinition ||--o{ ReminderParticipant : "reminder_id"
    ReminderDefinition ||--o{ ReminderCompletion : "reminder_id"
    ReminderDefinition }o--|| Team : "team_id"
    Team ||--o{ TeamMember : "team_id"
    AdminUser ||--o{ AdminRefreshToken : "admin_user_id"
    AdminUser ||--o{ ApiKey : "created_by_admin_id"
    AdminUser ||--o{ AdminAuditLog : "actor_admin_id"
    ApiKey ||--o{ AdminAuditLog : "actor_api_key_id"
```



## Table descriptions


| Table                      | Model                    | Description                                                                                                                                                                                     |
| -------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                    | `User`                   | Registered employees. Stores per-user reminder times, work days (JSON array of ISO weekday numbers 1–7), and max follow-up count. Default reminder times are `07:25` (pagi) and `16:05` (sore). |
| `reminder_definitions`     | `ReminderDefinition`     | Configured reminder schedules. `target` is `all_active` (all active users), `team` (members of `team_id`), or `custom` (only `reminder_participants`). `days` is a JSON array of weekday numbers. |
| `reminder_participants`    | `ReminderParticipant`    | Explicit phone enrollments for reminders with `target=custom`. Composite PK `(reminder_id, phone)`.                                                                                             |
| `teams`                    | `Team`                   | Named work groups. Used as reminder targets when `ReminderDefinition.target = team`.                                                                                                            |
| `team_members`             | `TeamMember`             | M:N membership between `users` and `teams`. Composite PK `(team_id, phone)`. Cascade-deleted when the user or team is removed.                                                                 |
| `reminder_deliveries`      | `ReminderDelivery`       | Per-delivery audit log. One row per job attempt. `kind` is `INITIAL` or `FOLLOWUP`. Status transitions: `QUEUED → SENT / FAILED / SKIPPED / EXPIRED`.                                           |
| `sent_message_log`         | `SentMessageLog`         | Idempotency store. Prevents duplicate message sends across retries. Keyed by a deterministic idempotency key.                                                                                   |
| `attendance_log`           | `AttendanceLog`          | Records attendance confirmations. `type` distinguishes morning/afternoon. Composite PK `(phone, date, type)`.                                                                                   |
| `reminder_completion`      | `ReminderCompletion`     | Tracks that a user completed a specific reminder on a specific date, used to halt follow-ups. Composite PK `(phone, date, reminder_id)`.                                                        |
| `flow_state`               | `FlowState`              | Stores mid-command conversational flow state per phone (e.g., multi-step wizard). `data` is a JSON object specific to `kind`.                                                                   |
| `pending_reminder_context` | `PendingReminderContext` | Records pending reminders for a phone. Composite PK `(phone, date, reminder_id)` — one row per pending reminder. Quick-reply `1` is routed FIFO (oldest `created_at` first). When no rows remain, the bot replies "Tidak ada reminder aktif saat ini." |
| `auto_resend_state`        | `AutoResendState`        | Tracks follow-up sequence state: count sent, max allowed, and when the next follow-up should run. Composite PK `(phone, date, reminder_id)`.                                                    |
| `leave_requests`           | `LeaveRequest`           | Employee leave records. `status` values: `approved`, `pending`, `rejected`. Used in eligibility checks to skip users on approved leave.                                                         |
| `holidays`                 | `Holiday`                | National and local holiday dates synced from `https://libur.deno.dev/api`. Used to skip reminders on holidays.                                                                                  |
| `rate_limit`               | `RateLimit`              | Inbound WhatsApp message rate limiting. Records timestamps per phone for 10-messages-per-60-seconds sliding window.                                                                             |
| `settings`                 | `Setting`                | Key-value store for runtime configuration (e.g., default reminder time overrides).                                                                                                              |
| `admin_users`              | `AdminUser`              | Web dashboard admin accounts. Passwords stored as argon2id hashes. Email is unique.                                                                                                             |
| `admin_refresh_tokens`     | `AdminRefreshToken`      | Refresh token records supporting family-based rotation and replay detection. `token_hash` is SHA-256 of the issued token.                                                                       |
| `api_keys`                 | `ApiKey`                 | API key records. `key_hash` is SHA-256 of the full `nrk_<base64url>` key. `key_prefix` enables fast pre-filter before hash comparison.                                                          |
| `admin_audit_logs`         | `AdminAuditLog`          | Immutable audit trail for all admin and API key actions. `metadata` stores action-specific context as JSON.                                                                                     |


## Indexing strategy


| Table                   | Indexed fields                          | Purpose                                                            |
| ----------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `reminder_deliveries`   | `(phone, date, reminder_id)`            | Efficiently query deliveries for a user on a given day             |
| `reminder_deliveries`   | `(status, created_at)`                  | Dashboard filtering by status with time ordering                   |
| `reminder_participants` | `phone`                                 | Reverse lookup: find all reminders a phone is enrolled in          |
| `reminder_definitions`  | `team_id`                               | Filter reminders by target team                                    |
| `team_members`          | `phone`                                 | Reverse lookup: find all teams a phone belongs to                  |
| `pending_reminder_context` | `(phone, date, created_at)`          | FIFO ordering of pending reminders per phone per day               |
| `leave_requests`        | `(phone, status, start_date, end_date)` | Eligibility check: active leaves for a phone in a date range       |
| `admin_refresh_tokens`  | `admin_user_id`                         | List all tokens for an admin (e.g., revoke all on password change) |
| `admin_refresh_tokens`  | `token_hash`                            | Token lookup on refresh — exact match by hash                      |
| `api_keys`              | `key_prefix`                            | Fast prefix-based key lookup before full hash comparison           |
| `admin_audit_logs`      | `created_at`                            | Time-ordered audit log pagination                                  |
| `rate_limit`            | `(phone, timestamp)`                    | Sliding-window rate limit queries                                  |


## Prisma singleton connection

All database access goes through a single Prisma client instance defined in `src/infra/prisma.ts`. This prevents connection pool exhaustion from multiple client instances across modules.

```typescript
// src/infra/prisma.ts (simplified)
import { PrismaClient } from '@prisma/client';
export const prisma = new PrismaClient();
```

Import `prisma` from `src/infra/prisma.ts` in repositories. Never instantiate `PrismaClient` directly in other files.

## Migration workflow

### Apply pending migrations (production / staging)

```bash
npx prisma migrate deploy
```

Applies all unapplied migrations from `prisma/migrations/` in order. Does not create new migrations. Use this in the Docker `CMD` and CI/CD pipelines.

### Create a new migration (development)

```bash
# 1. Edit prisma/schema.prisma

# 2. Generate and apply the migration locally
npx prisma migrate dev --name describe_your_change

# 3. Regenerate the Prisma client
npx prisma generate
```

The migration SQL file is written to `prisma/migrations/<timestamp>_describe_your_change/migration.sql`. Commit both `schema.prisma` and the new migration directory.

### Reset the database (local development only)

```bash
npx prisma migrate reset
```

Drops all tables, re-applies all migrations, and runs seed scripts if configured. Never run against staging or production.

### Regenerate the client after a schema change

```bash
npx prisma generate
```

Run after pulling changes that include schema modifications, and after every `migrate dev`. The generated client lives in `node_modules/@prisma/client`.

### Migration notes

See `[docs/data-migration.md](data-migration.md)` for notes on specific migration steps, data backfills, and breaking schema changes.