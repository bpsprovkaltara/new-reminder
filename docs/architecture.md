# new-reminder architecture

## Principles

Business state and WhatsApp sessions persist in PostgreSQL; Redis provides queues, throttling and coordination. The web role does not own a Baileys connection: the scheduler enqueues and the worker sends. Interfaces, adapters and repositories bound domain and integration code; root `src` is a symlink, not a second implementation.

## Tech stack

| Layer | Resolved technology | Source |
|---|---|---|
| Package manager | Bun 1.4.5 | `packageManager` |
| Backend | TanStack Start 1.170.3 on `Bun.serve`, Prisma 6.19.3, BullMQ 5.81.5, Baileys 7.0.0-rc14 | `bun.lock` |
| Dashboard | React 19.3.1, Vite 8.3.5, TanStack Start 1.170.3 | Runtime lock and `apps/web/package.json` |
| Infrastructure | External PostgreSQL and Redis | `DATABASE_URL`, `REDIS_URL` and Compose |

## System context

```mermaid
flowchart LR
  Admin[Administrator] --> Dashboard[React dashboard]
  Dashboard -->|REST with session cookies and CSRF| Web[Web role]
  Integration[External application] -->|REST with scoped API key| Web
  Web -->|Notifications and reminder tests| Redis[(Redis and BullMQ)]
  Web -.->|Status and QR via worker HTTP in split mode| Worker[Worker with Baileys]
  HolidayAPI[National holiday API] -->|Holiday calendar| Scheduler[Scheduler leader]
  Scheduler -->|Leader lock and scheduled jobs| Redis
  Redis <-->|Jobs, throttling, suppression and message ID mapping| Worker
  Employee[Employee] <--> WhatsApp
  WhatsApp <-->|Outbound messages, inbound replies and ACKs| Worker
  Worker -->|Signed status callback when configured| Integration
  Web <-->|Configuration, admin actions and delivery status| PG[(PostgreSQL)]
  Scheduler <-->|Eligibility, dispatch and due follow-ups| PG
  Worker <-->|Results, inbound activity and WhatsApp session| PG
```

Employees receive reminders and reply through WhatsApp. Administrators use the dashboard and commands. External integrations can send notifications to registered users and receive HMAC-signed callbacks.

`REMINDER_ROLE` selects `web`, `scheduler`, `worker`, or `all`. In split mode, the web role proxies WhatsApp status and pairing QR requests to the worker. The worker starts the three BullMQ consumers when WhatsApp becomes ready.

## Structure and layers

| Location | Responsibility |
|---|---|
| `apps/server/src` | Process wiring by `REMINDER_ROLE`, the HTTP server, and static files |
| `packages/domain/src` | Configuration, interfaces, services, repositories, modules, queues, workers and adapters |
| `apps/web/src/routes` | File-based pages (public `/` and `/login`, the dashboard from `/dashboard`), and the API and health routes |
| `apps/web/src/server` | Access rules and response helpers for those routes |
| `apps/web/src/queries` | TanStack Query server state |
| `packages/shared` | Shared constants |
| `prisma/schema.prisma`, `prisma/migrations/` | Database contract and schema changes |
| `test`, `apps/web/src` | Domain/integration tests and frontend Vitest tests |

`packages/domain` is the workspace package `@new-reminder/domain`. The server imports it by path, such as `@new-reminder/domain/infra/redis`, so every consumer in a process shares one Prisma client, Redis connection, metrics registry and WhatsApp session. Bun runs the TypeScript directly in every role; `tsc` only type-checks, using the web app's rules.

Do not manually edit generated `routeTree.gen.ts` or change the `src` symlink.

## HTTP layer

`apps/server/src/main.ts` runs `Bun.serve`. The `web` and `all` roles use `web-handler.ts`, which loads the built Start bundle (`apps/web/dist/server`) and chooses who answers:

| Path | Answered by |
|---|---|
| `/api/*`, `/livez`, `/readyz`, `/health`, `/metrics`, `/wa/status` | TanStack Start routes |
| `/api/*` ending in `%20` | `404`: Start drops the trailing space, which would reach another record |
| Everything else | Files in `apps/web/dist/client` or `WEB_DASHBOARD_STATIC_DIR`, otherwise the dashboard shell |

The `scheduler` and `worker` roles use `health-handler.ts` and never load the Start bundle. The bundle imports `@new-reminder/domain` instead of containing it, so the routes and the process share one state.

Each Start handler names one rule from `access` in `apps/web/src/server/access.ts`: `public`, `login`, `probe`, `signedIn`, `read`, `write`, `adminRead`, `adminWrite` or `healthToken`. The rule also applies `withHttpPolicy` (`packages/domain/src/web/http.ts`): Redis rate limit per client IP, JSON errors without internals, security headers, and the request metric labelled with the route template. Access is checked before the body is read. The client IP comes from the socket address that the server passes in the Start request context, then through `X-Forwarded-For` only as far as `WEB_TRUST_PROXY` allows.

A handler reads its body with `parseBody` and returns stored data with `filteredJson`, which sends only the fields its schema names (`apps/web/src/server/body.ts`, `response.ts`). The field types in `body.ts` accept the loose values that API clients already send, such as numbers as text. Anything longer than a few steps belongs in `packages/domain/src/services`, where a refusal is an `HttpError`.

## Request flow

1. Each scheduler tick selects minutes to process and checks reminder and user eligibility, workdays, holidays and leave.
2. The scheduler invokes `dispatchInitial` in the ReminderDelivery lifecycle module: claim a dispatch log, create a `QUEUED` delivery and enqueue an idempotent `reminder-outbound` job. On failure, it marks the row `FAILED` and releases the claim for the next tick. A partial unique index provides a final scheduled-delivery guard; ad-hoc tests and `FAILED` rows are excluded.
3. Before sending through Baileys, the worker checks SLA, WhatsApp readiness, leave/absence, 463 suppression and Redis throttling.
4. `recordDeliveryOutcome` permits only `QUEUED` → `SENT`/`FAILED`/`SKIPPED`/`EXPIRED` and locks final state. `SENT` schedules the next follow-up with Fibonacci intervals and `maxFollowups`; `dispatchDueFollowups` dispatches due work.
5. Pending reminder context maps quick replies to completion or attendance. Replies, absence, leave, limits and daily cleanup stop follow-ups through `stopFollowups`.
6. Ad-hoc notifications use `notification-outbound`, persistent status and a temporary message-ID mapping in Redis.
7. Ack 463 consumes the mapping once, blocks outreach, reconciles `SENT` to `FAILED` and schedules a callback. An incoming message removes the block.
8. The web app reads state and initiates mutations through REST, with cookie/CSRF or API-key scope as appropriate for each route.

### Scheduled reminder and follow-up

```mermaid
sequenceDiagram
  participant S as Scheduler leader
  participant P as PostgreSQL
  participant Q as BullMQ reminder-outbound
  participant W as WhatsApp worker
  actor U as Employee on WhatsApp

  S->>P: Read schedule, holiday, target, workday, leave and completion
  S->>P: Claim dispatch and create QUEUED delivery
  S->>Q: Enqueue with a deterministic job ID
  Q->>W: Deliver job
  W->>P: Check existing outcome, leave and completion
  Note over Q,W: Worker checks SLA, WhatsApp readiness and suppression, then applies outbound throttling
  alt Eligible at send time
    W->>U: Send WhatsApp reminder
    W->>P: Record SENT and schedule next follow-up if below the limit
    Note over W,P: Initial send also triggers creation of pending reply context
  else Expired, skipped or failed
    W->>P: Record EXPIRED, SKIPPED or FAILED
  end
  opt Quick reply completes the pending reminder
    U->>W: Reply 1
    W->>P: Save completion, remove pending context and stop follow-ups
  end
  opt Follow-up is due and still eligible
    S->>P: Claim due follow-up and create QUEUED delivery
    S->>Q: Enqueue follow-up through the same worker
  end
```

The next follow-up time comes from the Fibonacci intervals and is persisted in `AutoResendState`. An ad-hoc reminder test uses the same outbound queue and produces its own delivery record. It leaves scheduled dispatch and follow-up state independent.

### API notification and status callback

```mermaid
sequenceDiagram
  participant A as External application
  participant F as Web role
  participant P as PostgreSQL
  participant R as Redis and BullMQ
  participant W as WhatsApp worker
  participant WA as WhatsApp

  A->>F: POST /api/v1/notifications
  Note over A,F: Scoped key, registered phone, optional idempotency key and callback URL
  F->>P: Look up the caller's idempotency key when supplied
  alt Duplicate request
    F-->>A: Return existing notification
  else New request
    F->>P: Create QUEUED notification
    F->>R: Enqueue in notification-outbound
    F-->>A: Return notification ID and status
  end
  R->>W: Deliver notification job
  alt Eligible at send time
    W->>WA: Send WhatsApp message
    W->>R: Store temporary WhatsApp message ID mapping when available
    W->>P: Record SENT
  else SLA expired, suppressed or delivery failed
    W->>P: Record EXPIRED or FAILED
  end
  opt Callback configured
    W->>R: Enqueue status in notification-webhook
    R->>W: Deliver callback job
    W->>A: POST signed status callback
    W->>P: Record callback result
  end
  opt Later ACK 463
    WA-->>W: Outreach restricted
    W->>R: Suppress future outreach and consume notification mapping
    W->>P: Reconcile matched SENT notification to FAILED
    W->>R: Enqueue failure callback when configured
  end
  opt Status polling
    A->>F: GET /api/v1/notifications/{id}
    F->>P: Read latest status
    F-->>A: Return status
  end
```

`SENT` records a successful call to send the message. A later ACK 463 can revise that status. Suppression affects both outbound queues and is cleared by an eligible inbound message from the number. The callback worker validates the URL again, signs the raw JSON body, and retries transient failures within BullMQ limits.

### Dual priority lanes and 5-minute Wave pools

Outbound deliveries use two priority lanes coordinated across Redis (`infra/wave-pool.ts`), BullMQ job priorities/delays, and the WhatsApp outbound socket gate (`modules/whatsapp/outbound.ts`):

- **`urgent` lane:** Interactive replies, `priority: 'urgent'` 1:1 notifications, ad-hoc test reminders, and scheduled health reports bypass wave pooling (`delay = 0`, high BullMQ priority) and jump ahead of normal wave traffic in the outbound gate.
- **`normal` / bulk wave lane:** Scheduled reminders (ordered daily via deterministic seeded shuffle `hash(date + reminderId + phone)`), `priority: 'normal'` notifications, and `#broadcast` blasts (always individual 1:1 chats, never `@broadcast`) claim atomic slots in 5-minute Redis Wave pools (default 20 recipients/wave) with jittered intra-wave BullMQ delays, 4–8s randomized global inter-message spacing, faster trusted per-number spacing for Verified contacts, and wave-relative SLA deadlines (`scheduledReleaseAtMs + slaMs`).

See the [database ERD](database.md#entity-relationship-diagram) for the relationships among users, reminder definitions, deliveries, completions, follow-up state, and notifications.

### ReminderDelivery lifecycle module

`packages/domain/src/modules/reminder-delivery/` owns the lifecycle. Scheduler, worker, WhatsApp controller and web routes call its interface.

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
- TanStack Start serves both the dashboard and the API, so there is one web framework; see [ADR 0008](adr/0008-tanstack-start-as-the-only-web-framework.md).

See the immutable [ADR 0001](adr/0001-record-architecture-decisions.md).

## Exceptions

Worker discovery/status can expose sensitive pairing data; check actual route permissions before integration. The dashboard is an SPA that calls the REST API; it does not use TanStack server functions.
