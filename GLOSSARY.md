# Glossary

Domain terms for new-reminder, with code aliases where the implementation uses another name.

**Follow-up** is a reminder sent again to a recipient who has yet to acknowledge an active reminder. Its schedule is configurable per reminder or globally (`none`, periodic fixed intervals, or progressive intervals such as Fibonacci) and stops when the recipient acknowledges, enters a Mute window, or reaches the configured limit. The code currently stores state in `AutoResendState` and stops chains with `stopFollowups`.

**Test ad-hoc** is an initial reminder sent manually through `#remindertest` or the dashboard test action. It uses the `test` slot, bypasses scheduled reminder deduplication, can be repeated, and leaves the same day's scheduled reminder eligible to send. It never starts follow-ups. In code, use `mode: 'adhoc'` in `dispatchInitial`.

**ReminderDelivery** records one initial or follow-up attempt to one number and transitions from `QUEUED` to `SENT`, `FAILED`, `SKIPPED`, or `EXPIRED`. Ordinary delivery processing treats those outcomes as final. WhatsApp acknowledgement 463 has a separate `SENT` to `FAILED` reconciliation path.

**ReminderDelivery lifecycle module** handles initial dispatch and follow-ups in `packages/domain/src/modules/reminder-delivery/`. It owns claims, row creation, enqueueing and rollback, configured follow-up delays, status transitions, and stopping follow-ups.

**Reminder target** is who receives an organizational reminder: all active employees (`all_active`) or a per-reminder participant list (`custom`). There are no reusable groups or teams shared between reminders. In code, use `ReminderDefinition.target`.

**Organizational reminder** is a shared reminder managed by an administrator for `all_active` employees or a `custom` participant list. There are no system or built-in reminders; Absen Pagi and Absen Sore are ordinary Organizational reminders and can be deleted.

**Personal reminder** is a work-related reminder created and owned by an individual employee for their own phone number. It requires a Verified contact and pauses automatically after repeated unanswered deliveries. An administrator may delete any employee's Personal reminder from the dashboard; that action is audited and does not notify the owner on WhatsApp.

**Deleted reminder** is a `ReminderDefinition` with `deletedAt` set. It is hidden from listings, treated as not found on get/update/toggle/participant and WhatsApp command paths, and is never scheduled; delivery history and audit rows remain. A reminder without delivery history is hard-deleted instead. _Avoid_: conflating this with **Nonaktifkan**.

**Nonaktifkan** is a reversible pause (`isActive=false`, `deletedAt` null). The reminder stays visible and can be activated again; the scheduler does not dispatch it while it is paused.

**Notification** is a one-off event-driven WhatsApp message sent on behalf of an internal client application (such as Menara, Kinara, or Suaraku) to an internal employee, without Follow-ups. _Avoid_: reminder, broadcast.

**Blast** is a one-off administrative announcement delivered as individual chats to eligible Verified contacts, never via a native WhatsApp broadcast list.

**Cold contact** is a registered employee phone number (including one newly synced from Menara) that has not yet initiated an inbound WhatsApp message to the bot. Scheduled reminders and blasts are withheld from cold contacts to prevent outreach restrictions.

**Verified contact** is a registered employee phone number that has completed inbound WhatsApp onboarding with the bot, qualifying it for scheduled reminders, personal reminders, and blasts. _Avoid_: warm contact (informal alias).

**Wave pool** is a time-staggered delivery window (such as 5-minute intervals) used to pace bulk reminders, notifications, and blasts across distinct recipients while urgent one-to-one messages use an immediate priority lane.

**Acknowledgement mode** defines how a reminder treats recipient replies: any non-command reply (`any_reply`), a configured keyword (`keyword`), or no required reply (`none`, one-way informational reminder without Follow-ups).

**Mute window** is a time-bounded period—triggered automatically by a non-active Menara status (such as `CUTI`) or by an employee's one-step `#cuti` command—during which eligible reminders and active Follow-ups are paused until the end date passes or the employee unmutes early. _Avoid_: indefinite pause, HR leave approval.
