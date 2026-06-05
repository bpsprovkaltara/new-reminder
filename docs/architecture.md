# Architecture

new-reminder is a WhatsApp attendance reminder bot that sends scheduled check-in messages to BPS employees, tracks confirmations, and exposes an operations dashboard. The system is split into four independently deployable roles — scheduler, worker, web, and monolith (all) — all sharing a PostgreSQL database and a Redis instance.

## C4 context diagram

```mermaid
C4Context
    title System context — new-reminder

    Person(employee, "Employee", "Receives reminders and confirms attendance via WhatsApp")
    Person(admin, "Admin", "Manages users, reminders, and views dashboard")

    System(bot, "new-reminder", "WhatsApp attendance reminder bot with REST dashboard")

    System_Ext(whatsapp, "WhatsApp", "Messaging platform (Baileys / WhatsApp Web)")
    System_Ext(holidays, "libur.deno.dev", "Public Indonesian holiday API")
    System_Ext(sentry, "Sentry", "Error tracking (optional)")

    Rel(bot, whatsapp, "Sends/receives messages", "Baileys WebSocket")
    Rel(employee, whatsapp, "Reads reminders, sends quick reply")
    Rel(admin, bot, "Manages via WhatsApp commands or web dashboard")
    Rel(bot, holidays, "Syncs holiday data", "HTTPS")
    Rel(bot, sentry, "Reports errors", "HTTPS")
```



## Component diagram

```mermaid
graph TD
    subgraph Scheduler role
        CRON[Cron tick every 60s]
        ENQUEUE[enqueueInitialReminder]
        CRON --> ENQUEUE
    end

    subgraph Queue
        BULLMQ[(BullMQ\nreminder-outbound\nRedis)]
        ENQUEUE -->|job: initial/followup| BULLMQ
    end

    subgraph Worker role
        WORKER[BullMQ Worker\nconcurrency=1]
        BAILEYS[Baileys adapter\nWhatsApp WebSocket]
        THROTTLE[Outbound throttle\nRedis-backed]
        BULLMQ -->|consume job| WORKER
        WORKER --> THROTTLE
        THROTTLE --> BAILEYS
    end

    subgraph WhatsApp
        WA[WhatsApp\nemployee phone]
        BAILEYS -->|send reminder| WA
        WA -->|quick reply 1/2/3/4| BAILEYS
        BAILEYS -->|incoming message| HANDLER[message.controller]
        HANDLER -->|write confirmation| DB
    end

    subgraph Web role
        FASTIFY[Fastify\n/api/v1/*]
        SPA[React/Vite SPA\ndashboard/dist]
        FASTIFY --> SPA
        FASTIFY -->|read/write| DB
        FASTIFY -->|enqueue ad-hoc| BULLMQ
    end

    subgraph Storage
        DB[(PostgreSQL\nPrisma)]
        REDIS[(Redis\nBullMQ + throttle)]
    end

    WORKER -->|update delivery status| DB
    ENQUEUE -->|write QUEUED row| DB
    WORKER --> REDIS
    ENQUEUE --> REDIS
    FASTIFY --> REDIS
```



## Data flow — reminder lifecycle

1. **Cron tick**: `setInterval` fires every 60 000 ms in the scheduler role. `getMinutesSinceLastCheck` detects up to 5 missed minutes to handle restarts gracefully.
2. **Eligibility check**: for each active `ReminderDefinition`, the scheduler resolves the target audience (`all_active`, `team`, or `custom`), then `ReminderEligibilityService` filters users by work day, active status, holiday, and leave request.
3. **Enqueue**: for each eligible user, a `QUEUED` row is written to `reminder_deliveries` and a BullMQ job (`initial`) is pushed to the `reminder-outbound` queue. Job ID is `initial|{phone}|{reminderId}|{date}` — BullMQ deduplicates if the job already exists for that day.
4. **Consume**: the worker role picks up jobs from the queue. Before sending, the outbound throttle enforces a per-phone delay (Redis key, `THROTTLE_MIN_MS` + jitter).
5. **Send**: the Baileys adapter calls `sendMessage`. On success, the `reminder_deliveries` row is updated to `SENT` and a `SentMessageLog` idempotency record is written.
6. **SLA expiry**: if the job is not processed within `REMINDER_SLA_MINUTES` (default 15), BullMQ marks it as failed with reason `expired`. The worker's `failed` handler marks the delivery row `EXPIRED`.
7. **Follow-up**: if the user does not respond, the worker enqueues a `followup` job after a Fibonacci interval. Intervals in minutes: 5, 8, 13, 21, 34, 55, 89, 144, 233, 377. The sequence stops when `followup_seq` reaches the user's `max_followups`.
8. **Quick reply**: the employee replies `1` (morning) or `2` (afternoon). The Baileys adapter emits the message to `message.controller`, which calls `QuickReplyService`. The FIFO pending context (`pending_reminder_context`, oldest `created_at` first) determines which reminder is confirmed. On confirmation, an `AttendanceLog` row is written, the pending context row is cleared, and further follow-ups for that reminder are cancelled. If other pending reminders remain, the bot lists them and prompts the user to reply `1` again.
9. **Dashboard**: the web role reads all state from PostgreSQL via Fastify REST endpoints. Admins can view delivery counts, recent failures, and enqueue ad-hoc test reminders.

## Design decisions

### Why BullMQ

BullMQ stores jobs in Redis, giving durable, at-least-once delivery semantics. Jobs survive process restarts. Built-in retry with backoff, per-job TTL (SLA), and named queues allow fine-grained control. The alternative — in-process `setTimeout` chains — would lose all pending sends on restart and could not scale across multiple worker instances.

### Why role separation

Splitting scheduler, worker, and web into independent processes allows each to scale horizontally on its own axis:

- The scheduler is a single-leader process (only one instance should enqueue per minute to avoid duplicate jobs; BullMQ job ID deduplication provides a safety net).
- Queue processing is designed for multiple worker instances, and the Redis-backed throttle preserves per-phone ordering across processes. In production with a single WhatsApp bot account, run only one Baileys-owning `reminder-worker` unless each worker has a separate auth directory and WhatsApp account.
- The web role is stateless and can be scaled or deployed independently of the WhatsApp connection.

The WhatsApp Baileys session is the exception to stateless worker design. Only one process should own the mounted auth directory at `/app/.baileys_auth`, and that directory must be backed by persistent storage so redeploys do not force QR/pairing login again.

### Why Prisma

Prisma provides compile-time type safety for all DB queries, a declarative migration system (`prisma migrate`), and a generated client that tracks schema changes. This reduces the risk of silent runtime query errors and makes schema evolution reviewable through version-controlled migration files.

### Fibonacci follow-up rationale

A linear or constant follow-up interval would either flood the employee early (short interval) or be unresponsive late in the day (long interval). The Fibonacci sequence (5, 8, 13, 21 … minutes) provides aggressive early follow-up while backing off gracefully, mimicking an exponential backoff without growing too fast. The capped maximum (377 minutes ≈ 6 hours) ensures that even with many follow-up slots configured, the bot does not send messages outside working hours.
