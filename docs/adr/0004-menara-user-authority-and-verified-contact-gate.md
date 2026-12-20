# ADR 0004 — Menara-authoritative user lifecycle and verified-contact trust gate

**Date:** 2026-12-20
**Status:** Accepted

## Context

`new-reminder` synchronizes employee records from Menara (`menara_pegawai` → `users`) via snapshot and 15-minute incremental cursor polling. Code inspection revealed four lifecycle and anti-ban vulnerabilities:

1. Inbound WhatsApp messages from any unknown phone number still triggered open self-registration (`handleRegistration`), immediately inserting an active `users` row that received organizational reminders.
2. Newly synced `AKTIF` employees from Menara were created with `isActive: true` and immediately targeted by scheduled morning reminders as cold contacts who had neither saved the bot's number nor messaged it—the primary trigger for WhatsApp ack error `463`.
3. `POST /api/v1/users` bypassed `normalizePhone`, allowing raw `08...` keys that failed to match normalized `628...` Menara records and WhatsApp JIDs.
4. Menara-linked users could still have their Menara-owned `name` overwritten locally or be hard-deleted (cascading delivery history), while `missingPhone` and `phoneConflict` sync anomalies were only logged.

Separately, routine hourly Baileys WebSocket reconnections fired `BOT_STARTED` WhatsApp messages to admin phones on every `connection === 'open'` event, while split-role `REMINDER_ROLE=scheduler` deployments only logged daily health reports instead of delivering them through the worker queue.

## Decision

1. **Menara as single source of truth for employee identity.** When Menara sync is configured, open WhatsApp self-registration is disabled: unknown senders receive a polite notice directing them to register or update their WhatsApp number in Menara. Local non-Menara service/test accounts may only be created explicitly by administrators in the dashboard, and every user entry point must normalize phone numbers to `628...`. For rows with `menaraPegawaiId`, `name` and `phone` are read-only locally and hard-delete is forbidden (replaced by `isActive: false` deactivation); `missingPhone` and `phoneConflict` anomalies are surfaced in the admin dashboard.
2. **Cold contact vs Verified contact trust gate.** On migration, existing users with recorded bot interaction history are marked as `Verified contacts`. Newly synced Menara employees enter `users` as `Cold contacts` with zero automatic cold outreach: routine scheduled reminders, `#broadcast` blasts, and Personal reminders are withheld until the employee sends an inbound WhatsApp message (such as via a shared `wa.me` onboarding link), upon which the bot promotes them to `Verified contact` and replies with its official vCard so they can save the contact in one tap. Administrators also have a manual per-user activation invite action in the dashboard. One-to-one transactional `Notifications` from Menara, Kinara, and Suaraku remain allowed to Cold contacts and append an activation prompt footer automatically.
3. **Outage-gated admin connection alerts and queued health reports.** Routine WebSocket reconnections no longer send `BOT_STARTED` messages to admins; recovery notifications fire only after an outage exceeding a configurable minimum duration (default 30 minutes, `0` to disable). Scheduled health reports are enqueued for worker delivery according to Web Admin Settings (`off`, daily at `HH:MM`, or every `N` hours), reserving immediate alerts for actionable incidents (`loggedOut`, `reconnect_exhausted`, `reachout_restricted`).

## Consequences

**Positive:**

- Eliminates rogue WhatsApp registrations, duplicate unnormalized phone keys, accidental cascade history loss, and hourly admin reconnect spam.
- Protects the unofficial WhatsApp number's reputation by ensuring recurring outreach targets employees who have established two-way chat history and received the bot's contact card.

**Negative:**

- Newly onboarded employees in Menara do not receive routine scheduled reminders until they tap the `wa.me` activation link (or reply to their first transactional notification / admin activation invite).
