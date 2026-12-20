# ADR 0005 — Generic configurable reminder engine, time-bounded mute, and live settings

**Date:** 2026-12-20
**Status:** Accepted

## Context

Although `ReminderDefinition` was introduced to support multiple reminders, much of the runtime remained coupled to fixed morning/afternoon attendance (`absen_pagi` / `absen_sore`):

- Follow-up and confirmation templates hardcoded `"Absen"` and `"Balas 1"`, producing misleading copy for non-attendance and personal reminders.
- The non-admin `#setwaktu` command mutated global `absen_pagi`/`absen_sore` definitions for all employees while per-user `reminderPagi`/`reminderSore` columns went unread by `scheduler.ts`.
- Every reminder forced weekly day-of-week scheduling, hardcoded Fibonacci follow-ups (`defaults.FIBONACCI_INTERVALS`), unconditional national-holiday suppression, and `"1"`-only confirmation replies.
- `scheduler.ts` loaded all users every minute before checking whether any reminder matched the current `HH:MM` slot and executed N+1 leave/completion queries per recipient.
- Employee leave handling (`#izin` → `pending` `LeaveRequest` → WhatsApp `leave_ok_<id>` admin approval) duplicated HR bureaucracy—even though official BPS leave is governed in SIPECUT and synced via Menara—while `#pause` disabled `isActive` indefinitely with no end date, causing forgotten permanent opt-outs.
- Operational tuning required editing container `.env` variables and restarting services.

## Decision

1. **Unified generic and configurable reminder engine.** Organizational reminders and employee Personal reminders (created via WhatsApp `#ingatkan` wizard/one-liner, listed/removed via `#ingatanku`/`#hapus`, quota-capped, content-masked from admins in the dashboard, and auto-paused after a configurable streak of unanswered runs, default 3) share one configurable engine supporting:
   - **Schedule types:** `once` (specific date and time), `weekly` (selected weekdays), and `monthly` (day of month or first/last working day).
   - **Acknowledgement modes (`ackMode`):** `any_reply` (any non-command text/emoji confirms completion—matching a quoted reminder message first, otherwise the most recent pending reminder while retiring legacy `2`/`3`/`4` codes), `keyword` (configured keyword match), or `none` (one-way informational reminder with no pending context or follow-ups).
   - **Configurable follow-up policies and templates:** Follow-ups support `none` (`0`), `periodic` (fixed equal-interval minutes), or `progressive` / custom minute arrays (such as Fibonacci), with attendance-neutral initial, follow-up, and confirmation templates configurable globally and overridable per reminder.
   - **Per-reminder exception flags & batched scheduling:** Each reminder configures `respectHolidays`, `respectWorkingDays`, and `respectMute`. The scheduler evaluates matching reminder definitions for the current minute before querying eligible users and batch-fetches mutes and completions in bulk. `#setwaktu` global mutation and duplicate `AttendanceLog` dependencies are retired.
2. **One-step time-bounded Mute window (`#cuti`).** Replace bureaucratic `LeaveRequest` admin-approval pings and indefinite `#pause` with a generic time-bounded **Mute window**:
   - Upstream Menara non-`AKTIF` statuses (such as `CUTI`) mute reminders automatically.
   - On WhatsApp, `#cuti` (with `#izin` and `#jeda` as aliases) works in a single message without multi-turn prompts or admin approval bottlenecks by default: `#cuti` alone immediately mutes today and stops active follow-ups; `#cuti <days|weekday|date>` mutes through the target date up to a configurable maximum duration (default 14 days), auto-resuming the day after, while `#aktif` unmutes early. Administrators can inspect or cancel mutes in the dashboard and optionally toggle approval mode in settings.
3. **Structured live operational settings in Web Admin.** All non-secret operational parameters are organized into six structured Web Admin Settings sections (Schedules & Mute, Anti-Ban & Wave Pool, Personal Reminders & Trust Gate, Bot Health & Admin Alerts, External Sync, and Application Profiles & API Keys), persisted in PostgreSQL `settings` with Redis-coordinated cache invalidation across `web`, `scheduler`, and `worker` roles and full `AdminAuditLog` entries. Infrastructure secrets (`DATABASE_URL`, `REDIS_URL`, `WEB_JWT_ACCESS_SECRET`, `MENARA_API_KEY`, Baileys auth state) remain strictly in server environment configuration.

## Consequences

**Positive:**

- Any work workflow (attendance, monthly reporting, team deadlines, or private employee task reminders) can be configured without code changes, hardcoded attendance phrasing, or container restarts.
- Employees pause reminders during leave/travel in one message without spamming admins or risking permanent accidental `#pause`, while active follow-ups stop immediately.
- Idle-minute full user scans and N+1 dispatch queries in the scheduler are eliminated.

**Negative:**

- Requires a coordinated Prisma schema migration (extending reminder definitions, personal reminder privacy/auto-pause state, mute windows, and API key profiles) and updating existing tests and documentation that previously assumed hardcoded Fibonacci intervals and `1`/`2`/`3`/`4` quick replies.
