# Contributing

Thank you for contributing to new-reminder. This document describes conventions, workflow, and standards that keep the codebase consistent.

## Branching strategy

| Branch prefix | Purpose | Example |
|--------------|---------|---------|
| `main` | Production-ready code; protected | — |
| `feat/` | New user-visible feature | `feat/api-key-scopes` |
| `fix/` | Bug fix | `fix/scheduler-missed-tick` |
| `chore/` | Tooling, deps, CI, docs | `chore/update-prisma-6` |
| `refactor/` | Code restructure, no behavior change | `refactor/extract-eligibility-service` |

Branch from `main`, open a pull request back to `main`. Never commit directly to `main`.

## Commit messages — Conventional Commits

Format: `<type>(<scope>): <description>`

```
feat(scheduler): add catch-up for missed minutes on restart
fix(worker): pause BullMQ worker on WhatsApp close event
chore(deps): bump bullmq to 5.34.5
refactor(db): extract reminder-delivery repository
docs(api): document /api/v1/reminders endpoints
test(eligibility): add unit tests for weekend filtering
```

Rules:
- Use the imperative mood in the description ("add", not "added").
- Keep the first line ≤72 characters.
- Add a blank line before the body or footer if needed.
- Breaking changes: append `!` after type (`feat!:`) and add a `BREAKING CHANGE:` footer.

Accepted types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `perf`, `ci`.

Accepted scopes (non-exhaustive): `scheduler`, `worker`, `web`, `queue`, `db`, `infra`, `auth`, `api`, `whatsapp`, `deps`, `docker`.

## Dev setup

### Prerequisites

- Node.js 22+
- PostgreSQL 16 (local or Docker)
- Redis 7 (local or Docker)

### Steps

```bash
# 1. Clone and install
git clone https://github.com/<org>/new-reminder.git
cd new-reminder
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env — set DATABASE_URL, REDIS_URL, PRIMARY_ADMIN

# 3. Apply schema
npx prisma migrate deploy
npx prisma generate

# 4. Start in monolith mode
npm run dev
```

For Docker-based local infra only (no app containers):

```bash
docker compose up -d postgres redis
```

## Pre-PR checklist

Before opening a pull request, verify each item:

- [ ] `npm run lint` passes (no TypeScript errors)
- [ ] `npm run test` passes for affected areas
- [ ] New env vars are added to `src/config/env.ts`, `.env.example`, and `README.md`
- [ ] New DB models have a Prisma migration and an entry in `docs/data-migration.md`
- [ ] WhatsApp command changes are reflected in `README.md` command reference
- [ ] `CHANGELOG.md` entry added under `[Unreleased]` for any functional change
- [ ] No secrets, credentials, or `.baileys_auth` files committed
- [ ] Health endpoints (`/readyz`, `/livez`) still respond correctly

## Code placement rules

| What you are adding | Where it goes |
|--------------------|--------------|
| New env variable | `src/config/env.ts` + `.env.example` |
| Domain constant (message text, timing) | `src/config/defaults.ts` |
| New DB access query | New or existing `src/repositories/<entity>.repository.ts` |
| Business logic rule | `src/services/<domain>.service.ts` |
| New WhatsApp command | `src/interfaces/whatsapp/message.controller.ts` |
| New REST API route | `src/web/server.ts` |
| Cross-module event | `src/modules/reminder-events.ts` |
| One-off CLI script | `src/scripts/<name>.ts` |
| Reusable utility | `src/utils/<name>.ts` |
| Unit test | `test/unit/<name>.test.ts` |
| Integration test (requires live DB) | `test/integration/<name>.test.ts` |

## Review process

1. Open a pull request with a clear title and description linking to any related issue.
2. Self-review your diff before requesting a review.
3. At least one approval is required before merge.
4. Reviewer focuses on: correctness, test coverage, code placement, security (no secrets in logs or DB), and adherence to existing patterns.
5. Address all review comments before merging. Prefer resolving comments with a code change over a reply.
6. Squash-merge to `main` with a Conventional Commit message.

## Testing guidance

### Unit tests

- Location: `test/unit/`
- Use Node.js built-in `node:test` + `assert`.
- Mock external dependencies (Redis, Prisma, Baileys) — keep tests fast and offline.
- One test file per service/module under test.

### Integration tests

- Location: `test/integration/`
- Require a live PostgreSQL database and Redis instance.
- **Do not use a mock database.** Integration tests must exercise real queries through Prisma.
- Set `DATABASE_URL` and `REDIS_URL` in environment before running.
- Run with: `npm run test:integration`
- Clean up test data inside each test using `afterEach` / `after` hooks.

### Running tests

```bash
# All tests
npm run test

# Integration only (requires live DB + Redis)
npm run test:integration

# Type-check only
npm run lint
```

## Dependency update process

1. Check for outdated packages: `npm outdated`
2. Update one package at a time for significant version bumps (major/minor).
3. Read the package changelog for breaking changes before upgrading.
4. After updating, run `npm run lint && npm run test` to verify nothing broke.
5. For Prisma: after a Prisma version bump run `npx prisma generate` and verify all repository queries still type-check.
6. Commit as `chore(deps): bump <package> to <version>`.
7. Never auto-accept lockfile-only updates without verifying `npm run lint` passes — type definitions can change between patch versions.
