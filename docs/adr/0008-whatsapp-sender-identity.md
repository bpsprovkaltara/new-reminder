# ADR 0008 — WhatsApp sender identity

**Date:** 2026-12-27
**Status:** Accepted

## Context

Employees need to recognize which team is contacting them. For example, attendance reminders and reporting deadlines can reach the same employee from different WhatsApp numbers. The initial deployment expects one to three active bot numbers. This estimate sets no permanent limit.

## Decision

### Bot identity and selection

Administrators name and connect bots in the dashboard and monitor each connection separately. Each WhatsApp number can belong to only one [bot](../../CONTEXT.md). Reconnecting the same number preserves its history and assignments. Reject a pairing attempt that would replace a bot’s number. A different number requires a new bot and separate contact verification.

The original account becomes the first primary bot. Existing reminders and integrations keep that account. Changing the primary bot affects only messages without a designated sender. It never reassigns a reminder or API key, and no bot serves as an automatic fallback.

| Message | Sender selection |
|---|---|
| Organizational reminder | An administrator selects one bot for all recipients when creating or editing the reminder. |
| Personal reminder | The employee chooses a bot from a list during creation, even when starting the conversation with a different bot. |
| Application notification | An administrator assigns one bot to each API key. |
| Blast | An administrator chooses a bot for each `#broadcast` announcement. |
| Reminder test | The reminder determines the bot for both WhatsApp and dashboard tests. |
| Health reports and admin notifications without an API key | An administrator designates the primary bot. |

### Verification and activation

Contact verification applies to an employee number and a specific bot. The [verified contact rule](0004-menara-user-authority-and-verified-contact-gate.md) for scheduled reminders is evaluated for the selected bot. Messaging one bot does not verify the employee with another. Existing verification history applies only to the original bot.

The dashboard shows each employee’s verification status per bot and offers a separate activation link for each bot. An administrator chooses the sending bot when issuing a manual invitation. Adding a bot sends no invitations.

For `#test`, `#remindertest` and dashboard tests, check verification and outreach restrictions against the reminder’s bot, even if the administrator issued the command in a different chat. Show activation instructions if the recipient has yet to verify with that bot.

### Personal reminders

The sender list includes every active bot with which the employee is verified. A temporarily disconnected bot remains selectable and displays “Sedang terputus”. Both the guided and single-line forms of `#ingatkan` require an explicit choice before saving. If only one bot qualifies, the employee confirms that bot.

Employees can use `#ingatanku` and `#hapus` across bots. Each list entry identifies its sender. The quota applies once per employee. Self-service mute commands (`#cuti` and `#aktif`) apply across bots, subject to each reminder’s mute policy and the employee’s Menara status.

### Blasts

After the administrator chooses a bot, show its name and number, a message preview and counts of eligible and skipped recipients. Include only active employees verified with the chosen bot and free of outreach restrictions for that bot. Exclude the administrator who issued the command and every registered bot number. This verification requirement applies to every blast.

Wait for explicit confirmation in the original chat before enqueueing. Cancel the pending blast if the selected bot is disabled before confirmation.

### Application notifications

If the assigned bot is disabled, the API rejects new requests before enqueueing and reports that the bot is disabled. Each accepted notification retains its original sender through all retries. A later change affects new requests only. Transactional notifications to a cold contact for that bot retain the activation prompt and remain subject to outreach restrictions.

### Session ownership and outreach restrictions

One worker process manages independent WhatsApp sessions. Each bot has its own credentials, pairing state, connection lifecycle and exclusive session owner. Outbound pacing remains shared across bots, including per-recipient limits and the global outbound gate.

WhatsApp error 463 restricts the sending bot and recipient pair. Only an inbound message from that recipient to that bot or expiry of the restriction clears it. Other bots keep their own assignments. No blocked message is rerouted.

### Delivery and availability

An occurrence keeps its sending bot once queued. Editing the reminder changes the sender from the next occurrence onward. Initial messages, follow-ups and confirmations stay in the same chat. A reply can acknowledge only a pending reminder in that chat. Within it, quoted messages take priority, followed by the most recent matching reminder.

A temporary disconnection delays only the affected bot’s deliveries. They wait for the same bot until their original deadlines. Other bots continue independently.

An administrator can disable a bot with existing assignments. Close its connection and retain the saved session. The bot neither sends messages nor handles incoming commands or replies while disabled. Employees can still manage their personal reminders through other active bots.

Queued messages pause and keep their original deadlines. Skip schedules that fall due during the pause. On reactivation, resume unexpired work and future schedules automatically. Expired work stays expired, and reminders paused for other reasons stay paused.

## Consequences

- One process simplifies operation for the expected one to three accounts. Restarting it reconnects all enabled bots together.
- Separate sender identities for two audiences require separate organizational reminders.
- Employees may need to contact several bots before receiving all scheduled reminders and announcements.
- Keeping each conversation with its original sender means an outage can cause a message to expire even when another bot is available.
