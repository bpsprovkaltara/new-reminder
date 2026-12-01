# new-reminder architecture

## Principles

Business state and WhatsApp sessions persist in PostgreSQL; Redis provides queues, throttling and coordination. The web role does not own a Baileys connection: the scheduler enqueues and the worker sends. Interfaces, adapters and repositories bound domain and integration code; root `src` is a symlink, not a second implementation.

## Tech stack

| Layer | Resolved technology | Source |
|---|---|---|
| Package manager | Bun 1.3.14 | `packageManager` |
| Backend | Fastify 5.11.0, Prisma 6.19.3, BullMQ 5.81.3, Baileys 7.0.0-rc14 | `bun.lock` |
| Dashboard | React 19.2.8, Vite 8.2.0, TanStack Start | Runtime lock and `apps/web/package.json` |
| Infrastructure | External PostgreSQL and Redis | `DATABASE_URL`, `REDIS_URL` and Compose |

## System context

```mermaid
flowchart LR
  Employee --> WhatsApp
  Admin --> Web[Dashboard SPA]
  Web --> API[Fastify web role]
  Scheduler[Scheduler leader] --> Redis[Redis BullMQ and throttle]
  Redis --> Worker[Baileys worker]
  Worker --> WhatsApp
  WhatsApp --> Worker
  API --> PostgreSQL
  Scheduler --> PostgreSQL
  Worker --> PostgreSQL
  Worker --> Callback[Validated HTTP callback]
```

Employees receive reminders and reply through WhatsApp. Administrators use the dashboard and commands. External integrations can send notifications to registered users and receive HMAC-signed callbacks.

## Structure and layers

| Location | Responsibility |
|---|---|
| `apps/api/src/main.ts` | Process wiring by `REMINDER_ROLE` |
| `apps/api/src/domain` | Configuration, interfaces, services, repositories, modules, queues, workers and adapters |
| `apps/web/src/routes` | File-based SPA routes |
| `apps/web/src/queries` | TanStack Query server state |
| `packages/shared` | Shared constants |
| `prisma/schema.prisma`, `prisma/migrations/` | Database contract and schema changes |
| `test`, `apps/web/src` | Domain/integration tests and frontend Vitest tests |

Fastify serves the static dashboard build in `apps/web/.output/public`, or the configured `WEB_DASHBOARD_STATIC_DIR`. Do not manually edit generated `routeTree.gen.ts` or change the `src` symlink.

## Request flow

1. Each scheduler tick selects minutes to process and checks reminder and user eligibility, workdays, holidays and leave.
2. The scheduler invokes `dispatchInitial` in the ReminderDelivery lifecycle module: claim a dispatch log, create a `QUEUED` delivery and enqueue an idempotent `reminder-outbound` job. On failure, it marks the row `FAILED` and releases the claim for the next tick. A partial unique index provides a final scheduled-delivery guard; ad-hoc tests and `FAILED` rows are excluded.
3. Before sending through Baileys, the worker checks SLA, WhatsApp readiness, leave/absence, 463 suppression and Redis throttling.
4. `recordDeliveryOutcome` permits only `QUEUED` → `SENT`/`FAILED`/`SKIPPED`/`EXPIRED` and locks final state. `SENT` schedules the next follow-up with Fibonacci intervals and `maxFollowups`; `dispatchDueFollowups` dispatches due work.
5. Pending reminder context maps quick replies to completion or attendance. Replies, absence, leave, limits and daily cleanup stop follow-ups through `stopFollowups`.
6. Ad-hoc notifications use `notification-outbound`, persistent status and a temporary message-ID mapping in Redis.
7. Ack 463 consumes the mapping once, blocks outreach, reconciles `SENT` to `FAILED` and schedules a callback. An incoming message removes the block.
8. The web app reads state and initiates mutations through REST, with cookie/CSRF or API-key scope as appropriate for each route.

### ReminderDelivery lifecycle module

`apps/api/src/domain/modules/reminder-delivery/` owns the lifecycle. Scheduler, worker, WhatsApp controller and web routes call its interface.

| Function | Caller | Responsibility |
|---|---|---|
| `dispatchInitial({ mode: 'scheduled' })` | Scheduler | Initial slot delivery, deduplicated by phone/reminder/day (`initialDispatchKey`) |
| `dispatchInitial({ mode: 'adhoc' })` | `#remindertest`, `POST /reminders/:id/test` | Repeatable test send; does not block scheduled sends or start follow-ups |
| `dispatchDueFollowups` | Scheduler | Claim and dispatch due follow-ups; fully roll back on enqueue failure |
| `recordDeliveryOutcome`, `isDeliveryFinal` | Worker | Final-state guard and follow-up scheduling |
| `stopFollowups(reason, scope)` | WhatsApp controller, scheduler | Central stop operation and consistent logs without phone numbers |

The old delivery/auto-resend database facade previously called directly by scheduler and worker has been removed.

## Security model

The dashboard uses JWT access cookies, rotating hashed opaque refresh tokens and double-submit CSRF; integrations use scoped API keys. Callback URLs pass SSRF guards on intake and before worker delivery; callbacks sign the raw body with HMAC. PostgreSQL-backed Baileys sessions remain sensitive credentials. Do not log PII, WhatsApp content, tokens or pairing codes.

## External integrations

WhatsApp/Baileys can disconnect or reject outreach; readiness and reconciliation do not guarantee delivery. Holiday data is synchronized through an external API; Sentry is optional. PostgreSQL and Redis must be available separately from the application Compose stack. Callback failures are logged and retried according to configuration.

## Design decisions

- BullMQ persists queues across restarts and supports retry and delay; process state and timers are not authoritative business state.
- Separate scheduler, worker and web roles limit ownership; a WhatsApp account/session has one worker owner.
- Prisma centralizes typed schema, queries and reviewable migrations.
- Fibonacci follow-ups increase intervals while remaining subject to eligibility, SLA and `maxFollowups`.
- PostgreSQL auth state avoids dependence on the legacy auth directory.

See the immutable [ADR 0001](adr/0001-record-architecture-decisions.md).

## Exceptions

Worker discovery/status can expose sensitive pairing data; check actual route permissions before integration. The dashboard is an SPA, not a generic TanStack server-functions/API-route implementation.
