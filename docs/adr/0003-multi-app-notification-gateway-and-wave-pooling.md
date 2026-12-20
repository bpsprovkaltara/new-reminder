# ADR 0003 — Multi-application notification gateway and wave-pooled delivery

**Date:** 2026-12-20
**Status:** Accepted

## Context

`new-reminder` is expanding from a standalone attendance bot into the shared internal WhatsApp notification gateway for three BPS Provinsi Kalimantan Utara applications: **Menara** (HR consultation service notifications, where Menara's privacy contract forbids putting question bodies or NIPs in notification text), **Kinara** (task assignments, reviews, and deadlines), and **Suaraku** (service ticket and report updates).

The existing `/api/v1/notifications` implementation already isolates idempotency keys and read queries per `ApiKey` and delivers HMAC-signed status webhooks, which Suaraku consumes. However, four architectural limitations block multi-application scale and account safety:

1. `NOTIFY_WEBHOOK_SECRET` and `NOTIFY_DEFAULT_CALLBACK_URL` are single global environment variables shared across all callers, so rotating one application's webhook secret breaks the others.
2. Callers can address recipients only by `phone`, creating friction and false `400 unknown_user` failures when an employee updates their phone number in Menara during the 15-minute sync polling window.
3. Outbound Redis throttling (`throttleOutboundPerPhone`) spaces repeat sends to the *same* phone number (3–5s) but lets bursts across *distinct* recipients pass through the global socket gate at `250ms + jitter` (~60 recipients in ~20 seconds), risking WhatsApp outreach restriction (ack error `463`). Meanwhile, `REMINDER_SLA_MINUTES` and `NOTIFY_SLA_MINUTES` (15 minutes) are measured from intake time, expiring batches that are deliberately staggered across 5–15+ minute windows.
4. Native WhatsApp Broadcast Lists (`<id>@broadcast`) were considered as an anti-ban alternative, alongside a centralized message-template registry inside `new-reminder`.

## Decision

1. **Internal employee recipient boundary with multi-identifier lookup.** Gateway notifications remain restricted to internal employees registered in `users` (no external/public numbers). `POST /api/v1/notifications` and `POST /api/v1/notifications/batch` accept `menaraPegawaiId`, `nip`, or `phone`. When Menara sync is configured and a target identifier misses locally, the gateway runs an on-demand incremental Menara sync (single-flight, 30-second cooldown) before rejecting with `400 unknown_user`.
2. **Per-application `ApiKey` profiles and caller-rendered thin envelopes.** Each `ApiKey` acts as an application profile (`appCode`: `menara` | `kinara` | `suaraku`, `appLabel`, `defaultCallbackUrl`, and an isolated per-key `webhookSecret` managed in Web Admin Settings). Client applications own their domain message wording and send a standardized thin envelope (`recipient`, `message`, optional `topic` rendered as a uniform `*[APP · Topic]*` header, `priority`: `urgent` | `normal`, and mandatory `{app}:{module}:{entityId}:{event}` `idempotencyKey`). Double SSRF validation (intake and worker) enforces public HTTPS callback URLs by default, keeping private-network callbacks behind explicit operator opt-in.
3. **Wave-pooled 1:1 delivery and dual priority lanes (rejecting native `@broadcast`).** We do not use native WhatsApp Broadcast Lists: `@whiskeysockets/baileys@7.0.0-rc14` only implements `status@broadcast` (Stories) and routes other JIDs as 1:1 chats, native broadcast silently drops recipients who have not saved the bot's number, and it prevents per-recipient personalization and delivery auditing. Instead, outbound traffic uses two lanes:
   - **`urgent` lane** (`<1–2 min` target): interactive replies and urgent single-recipient transactional notifications.
   - **`normal` / `bulk` wave lane**: scheduled reminders, batch notifications, and `#broadcast` blasts are automatically partitioned into configurable 5-minute Wave pools (default 20 recipients per 5-minute wave, 4–8s randomized global inter-message spacing, daily seeded recipient shuffle for fairness, and faster trusted profile pacing for Verified contacts). SLA expiration (`EXPIRED`) is calculated from `wave_scheduled_at + sla_minutes` rather than intake time.

## Consequences

**Positive:**

- Rotating webhook credentials or callback URLs in Menara, Kinara, or Suaraku is isolated per application without container restarts or cross-app downtime.
- Client applications keep full autonomy over domain copy (and Menara's HR confidentiality rules) without cross-repo deployments for wording changes, while employees receive consistent `*[APP · Topic]*` attribution.
- Multi-recipient bursts are smoothed into human-paced 5-minute waves without premature SLA expiration or silent broadcast drops, and the 1:1 model stays compatible with a future WhatsApp Cloud API migration (ADR 0002).

**Negative:**

- Bulk sends to large cohorts take multiple 5-minute waves by design rather than arriving at the exact same second; callers must treat delivery as asynchronous via webhook callbacks.
- Schema migration and backward-compatible fallback to global `NOTIFY_WEBHOOK_SECRET` are required while Suaraku transitions to a dedicated per-app profile.
