# Agent guide — new-reminder

## Project identity

A WhatsApp reminder and notification service with a web administration dashboard. The monorepo contains a server process, a domain package with the Fastify API, a React/Vite web app, a shared package, PostgreSQL, Redis, and BullMQ workers.

## Stack

See [architecture](docs/architecture.md) for dependencies and process roles. Bun and `bun.lock` are the package-manager sources of truth.

## Commands

Run from the repository root. See `package.json` and [development](docs/development.md) for all scripts.

```bash
bun install
bun run dev
bun run dev:api
bun run dev:web
bun run dev:stack
bun run build
bun run build:web
bun run start
bun run start:scheduler
bun run start:worker
bun run start:web
bun run prisma:generate
bun run prisma:migrate
bun run users:import
bun run users:sync-menara
bun run web:bootstrap-admin -- <email> '<password>'
bun run check
bun run test:unit
bun run test:integration
bun run test:coverage
```

## Source of truth

Source and tests define behavior; manifests, executable configuration, Prisma schema and migrations define implementation and commands. Compare `.env.example` to `packages/domain/src/config/env.ts`; documentation provides context. Do not invent paths, scripts, endpoints or contracts.

## Structure / Layers

See [architecture](docs/architecture.md). Root `src` is a symlink to `packages/domain/src`; put new domain implementation at its canonical path. `apps/server` holds the process wiring and HTTP server and imports the domain as `@new-reminder/domain/<path>`; Bun runs the TypeScript directly. Pages and API routes live in `apps/web/src/routes`, and the server loads them from the web build; routes still on Fastify are in `packages/domain/src/web/routes`. Every API handler names a rule from `apps/web/src/server/access.ts`; do not edit generated `routeTree.gen.ts`.

## Invariants and flows

- The scheduler checks schedule, holidays, leave, active users and reminder definitions, creates a `QUEUED` delivery, and enqueues it in Redis. The worker checks SLA, WhatsApp availability, completion, leave and suppression before sending; PostgreSQL records terminal status.
- Fibonacci follow-ups use `defaults.FIBONACCI_INTERVALS`. Jobs past their reminder or notification SLA expire without sending. Preserve Redis per-number throttling and the global outbound gate.
- `/api/v1/notifications` queues asynchronous delivery. WhatsApp ack error 463 blocks outreach, consumes the message mapping once, reconciles `SENT` to `FAILED`, and schedules a failure callback when configured. An inbound message lifts the block. Preserve idempotency, suppression, terminal states and reconciliation.
- Persist business state in PostgreSQL. Preserve idempotency keys, queue job IDs, role separation and external-I/O timeout, bounded retry and redacted logging. The `web` role must not start Baileys or the scheduler; `scheduler` must not own a WhatsApp session. Never let multiple workers own the same account.
- Access the database through the existing Prisma/repository/facade boundaries; add migrations instead of changing applied migrations. Follow `/api/v1` routing, authorization, schemas, rate limits and administrative audit patterns.
- BPS UI primitives are registry copies; change them in the design-system repo. From `apps/web`, `node scripts/bps-ui.mjs status` lists outdated or edited copies, `node scripts/bps-ui.mjs update [item]` pulls them (then review `src/styles.css`), and `bun run ui:check` (part of `bun run check`) fails when a copy differs from `bps-ui.lock.json`. Inspect `bunfig.toml` and trusted/patched dependencies before dependency changes.

## Security

- Admin uses JWT access/refresh cookies; mutations require double-submit CSRF. Refresh tokens rotate and are stored hashed. Server integrations use scoped API keys through bearer or `X-Api-Key`.
- Webhooks sign the raw JSON body with HMAC-SHA256 and `NOTIFY_WEBHOOK_SECRET` in `X-Signature`; changing the body or header changes the contract.
- Enforce callback SSRF guards both on intake and delivery: reject userinfo, non-HTTP(S), automatic redirects, loopback, private/link-local/metadata IPs and blocked DNS. Private-IP override is an explicit operator decision.
- Enforce rate limits and throttles in Redis. Validate trust-boundary input and use Prisma queries rather than constructing SQL from user input. Do not log message bodies, credentials, pairing codes or unnecessary PII. Never commit secrets, `.env`, credentials or sessions. JWT access secrets require at least 32 characters.

## How to work

Inspect the affected source and tests before editing. Keep changes focused, preserve other work, validate framework behavior against the installed version, and never run services, migrations or integration tests against production data.

Follow the workspace rules in `../../WORKFLOW.md` when available. For linked worktrees, resolve the workspace from the main checkout using `git rev-parse --path-format=absolute --git-common-dir`. A standalone clone needs only this repository.

## Verification

| Change | Minimum check |
|---|---|
| Documentation | Check touched links, paths and commands against source; run `git diff --check` |
| API/domain | `bun run lint` and relevant tests |
| Unit / integration | `bun run test:unit`; `bun run test:integration` with isolated test PostgreSQL, Redis and queue prefix |
| Web | `bun run --cwd apps/web typecheck`, `lint` and `test`; use `test:e2e` for browser flows |
| Coverage / broad changes | `bun run test:coverage`; `bun run check` for workspace CI checks |

API coverage uses a global 80% threshold; web coverage thresholds apply to the files listed in `apps/web/vitest.config.ts`. See [testing](docs/testing.md); do not claim a check passed without running it.

## Definition of Done

Requirements and relevant tests are satisfied; security, queue semantics and contracts remain intact; changed code targets 80% coverage; source, schema and documentation agree; skipped checks are disclosed; the reviewed diff is free of secrets and whitespace errors.

## References

`PRODUCT.md`, `DESIGN.md`, `docs/architecture.md`, `docs/api.md`, `docs/database.md`, `docs/development.md`, `docs/migrations.md`, `docs/operations.md`, `docs/notification-integration-guide.md`, `docs/testing.md`, `docs/adr/`.

<!-- SKILL-ROUTING:START -->
## Skills

| Skill | When to use |
|---|---|
| `verify-new-reminder` | Verify dashboard behavior and isolated test database effects in a headless browser, without sending WhatsApp messages. |
| `api-design` | Design or update REST contracts. |
| `backend-patterns` | Design queue, worker or backend architecture. |

<!-- SKILL-ROUTING:END -->
