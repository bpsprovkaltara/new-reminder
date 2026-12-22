# ADR 0007 — Reminder delete semantics (`deletedAt`)

**Date:** 2026-12-21
**Status:** Accepted

## Context

`DELETE /api/v1/reminders/:id` treated a reminder that already had delivery history as a pause: it set `isActive=false` and left the row in listings. Dashboard copy called that "soft delete", so **Hapus** and **Nonaktifkan** were indistinguishable. Absen Pagi (`absen_pagi`) and Absen Sore (`absen_sore`) could be paused this way but never actually removed from the list.

There are no system or built-in reminders. Organizational reminders, including attendance slots, and Personal reminders are the same `ReminderDefinition` rows. Delivery history (`reminder_deliveries`, completions, audit) must remain reportable after a reminder is removed from operations.

## Decision

1. **No built-in reminders.** Every definition, including `absen_pagi` and `absen_sore`, can be deleted by an administrator. Recreating the same id is a new live definition: upsert clears `deletedAt`, keeps delivery history attached, and clears the old participants, pending reply context, follow-up state, and auto-pause counters so nobody is re-enrolled silently. The response carries `revived: true` and the dashboard says so (decided 2026-12-22).
2. **Delete with delivery history** sets `deletedAt` to now and `isActive=false`, writes `reminder_soft_delete`, keeps `softDeleted: true` and `deliveryCount` in the HTTP response, hides the row from every live read path, stops active Follow-ups, and leaves history rows intact.
3. **Delete without delivery history** hard-deletes the definition (and pending / Follow-up runtime state) as before, with `softDeleted: false`.
4. **Nonaktifkan** remains a reversible pause: `isActive=false` with `deletedAt` null. Paused reminders stay in listings and WhatsApp admin lists; the scheduler does not dispatch them.
5. **Exclusion is at the repository/facade.** Callers that list, get-by-id, update, toggle, manage participants, schedule, or offer WhatsApp commands never see `deletedAt != null`. Analytics and delivery title lookup may still resolve a deleted id so reports stay labeled.
6. **Admin delete of a Personal reminder** uses the same endpoint, is audited, and sends no WhatsApp notice to the owner. Employees keep `#hapus` for their own Personal reminders.

## Consequences

**Positive:**

- Hapus removes a reminder from the dashboard and runtime; Nonaktifkan stays a pause.
- Attendance history and audit remain after Absen Pagi/Sore are deleted.
- `#test` and `#setdefault` after a missing default slot report absence or skip the definition update instead of throwing.

**Negative:**

- Soft-deleted ids still occupy the primary key. Recreating the same id un-deletes the row and reattaches existing delivery history; participants must be enrolled again.
- There is no restore or archive UI in this decision.
