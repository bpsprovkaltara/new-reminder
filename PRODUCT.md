# new-reminder product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Employees receive WhatsApp attendance reminders. Admins operate the bot through the dashboard.

## Product Purpose

Send scheduled reminders, record confirmations, track delivery outcomes, and send ad hoc WhatsApp notifications to registered users. Success requires traceable delivery and confirmation statuses beyond queue acceptance.

## Operating Context

The `all`, `scheduler`, `worker`, and `web` roles share PostgreSQL and Redis, which run outside the application's Compose stack. The scheduler queues work. One worker owns the WhatsApp session per account and `sessionId`. The web role serves the REST API and SPA. Admins use cookie sessions with CSRF protection, and external applications use scoped API keys.

## Capabilities and Constraints

- The dashboard manages reminders, users, participants, schedules, deliveries, notifications, and administrative settings.
- Reminders account for working days, holidays, leave, follow-ups, suppression, idempotency, and SLAs.
- Asynchronous notifications expose status, per-caller idempotency, and HMAC-signed callbacks.
- WhatsApp acknowledgement 463 can reconcile `SENT` to `FAILED` and block outreach. An inbound message lifts the block.
- PostgreSQL stores active Baileys sessions. The old auth directory is a legacy artifact.
- Keep personal data, WhatsApp message bodies, tokens, and pairing credentials out of logs and public documentation.

## Brand Commitments

Keep the new-reminder name, the Indonesian-language operations dashboard, and the existing BPS Provinsi Kalimantan Utara design system.

## Evidence on Hand

The schema, migrations, routes, and tests define the supported behavior. The packages live in `apps/server`, `apps/web` and `packages/domain`. The root `src` symlink points to the domain package. [README](README.md), [API](docs/api.md), and [notification integration](docs/notification-integration-guide.md).

## Product Principles

1. Keep business state and essential sessions across restarts.
2. Preserve confirmations, terminal statuses, and idempotency when simplifying flows.
3. Show operational status in the dashboard and enforce the appropriate authentication for admin and integration access.
4. Protect employee privacy and callback integrity in every integration.
