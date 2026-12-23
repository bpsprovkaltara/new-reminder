# ADR 0006 — No automatic activation invite after Menara sync

**Date:** 2026-12-21
**Status:** Accepted

## Context

ADR 0004 established Menara as the identity authority and a Cold vs Verified contact trust gate: newly synced employees enter as Cold contacts with zero automatic cold outreach. Scheduled reminders stay withheld until inbound WhatsApp (or a deliberate admin activation invite).

Menara sync can create or adopt many users in one run. Automatically enqueueing activation invites after sync would turn that first snapshot into mass cold outreach and risk WhatsApp ack error `463`. Admins still need a way to invite those users once they are ready.

## Decision

After Menara sync, Cold contacts receive **no** automatic activation invite. Sync creates or updates users only.

Administrators send invites explicitly through `POST /api/v1/users/bulk-action` with `action: invite` (queued and throttled like the single-user invite). The Users dashboard shows a pending-invite banner for Menara-linked, active, non-Verified users and a **Tampilkan** filter (`menara=linked&active=true&trust=cold`) so the admin can select and invite in bulk.

## Consequences

**Positive:**

- A large first sync cannot trigger mass cold outreach.
- Invite volume stays under Redis per-number throttling and the global outbound gate.
- Aligns with ADR 0004: Cold contacts get no automatic outreach.

**Negative:**

- Newly synced employees stay unverified until an admin invites them or they message the bot. Scheduled reminders remain withheld until then.
