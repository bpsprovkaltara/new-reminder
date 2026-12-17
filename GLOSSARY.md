# Glossary

Domain terms for new-reminder, with code aliases where the implementation uses another name.

**Follow-up** is a reminder sent again to an employee who has yet to respond. Fibonacci delays (`defaults.FIBONACCI_INTERVALS`) apply until the employee replies, attendance is recorded, leave applies, or the limit is reached. The code calls this auto-resend (`AutoResendState`). The ReminderDelivery lifecycle module stops it with `stopFollowups`. Keep the existing Prisma table and model names.

**Test ad-hoc** is an initial reminder sent manually through `#remindertest` or the dashboard test action. It uses the `test` slot, bypasses scheduled reminder deduplication, can be repeated, and leaves the same day's scheduled reminder eligible to send. It never starts follow-ups. In code, use `mode: 'adhoc'` in `dispatchInitial`.

**ReminderDelivery** records one initial or follow-up attempt to one number and transitions from `QUEUED` to `SENT`, `FAILED`, `SKIPPED`, or `EXPIRED`. Ordinary delivery processing treats those outcomes as final. WhatsApp acknowledgement 463 has a separate `SENT` to `FAILED` reconciliation path.

**ReminderDelivery lifecycle module** handles initial dispatch and follow-ups in `apps/api/src/domain/modules/reminder-delivery/`. It owns claims, row creation, enqueueing and rollback, Fibonacci delays, status transitions, and stopping follow-ups.

**Reminder target** is who receives a reminder: all active employees (`all_active`) or a per-reminder participant list (`custom`). There are no reusable groups or teams shared between reminders. In code, use `ReminderDefinition.target`.
