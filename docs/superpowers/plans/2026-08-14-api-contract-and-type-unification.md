# API Contract And Type Unification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Standardize backend and frontend API contracts on camelCase, share API types through `@new-reminder/shared`, protect responses with explicit mappers and Fastify response schemas, and migrate internal domain records without changing business behavior.

**Architecture:** Keep Prisma field names and database mappings intact, but make application-facing domain records camelCase. Keep API DTOs in the shared workspace package, map internal records to DTOs at the web boundary, and migrate entities incrementally in one worktree so backend and dashboard stay compatible after every phase.

**Tech Stack:** TypeScript, Fastify 5, Prisma 6, React 19, TanStack Router, pnpm workspaces, Node test runner, Vitest.

**Spec:** `docs/superpowers/specs/2026-08-14-api-contract-and-type-unification-design.md`

## Global Constraints

- API request and response fields use camelCase; no compatibility aliases are added.
- `hariKerja` is represented as `number[]` at the API boundary.
- Internal domain records in `apps/api/src/domain/db/types.ts` use camelCase.
- API responses must pass explicit mapper functions and Fastify response schemas with `additionalProperties: false`.
- Preserve auth, CSRF, idempotency, SLA, queue, SSRF, and WhatsApp behavior.
- Do not edit the root `src` symlink or create a second implementation tree.
- Existing unrelated worktree changes must remain untouched.

## File Map

- Create `packages/shared/src/types/*.ts`: shared API DTOs and input contracts.
- Modify `packages/shared/src/index.ts`: public shared-type exports.
- Modify `apps/api/src/domain/db/types.ts`: camelCase internal records.
- Modify repository/facade/service/queue/controller consumers: compile-safe internal rename.
- Modify `apps/api/src/domain/web/mappers.ts`: API boundary mappers.
- Modify API route modules: camelCase input schemas, response schemas, mapper application.
- Modify `apps/web/src/pages/*.tsx` and `apps/web/src/api.ts`: shared type imports and camelCase payloads/fields.
- Modify/add focused tests under `test/` and `apps/web/src/**/*.test.*`.
- Update `docs/api.md` after the implementation reflects the final contract.

### Task 1: Add Shared Contract Types

**Files:**
- Create: `packages/shared/src/types/common.ts`
- Create: `packages/shared/src/types/user.ts`
- Create: `packages/shared/src/types/team.ts`
- Create: `packages/shared/src/types/reminder.ts`
- Create: `packages/shared/src/types/delivery.ts`
- Create: `packages/shared/src/types/notification.ts`
- Create: `packages/shared/src/types/auth.ts`
- Create: `packages/shared/src/types/audit.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `apps/web/src/test/shared-contracts.test.ts`

- [ ] Add the exact shared types from the approved spec: `PaginatedResponse`, `MutationResponse`, `User`, `Team`, `TeamMember`, `Reminder`, `Delivery`, `DeliveryFailure`, `Notification`, `Me`, `ApiKey`, and `AuditLog`, with camelCase fields and `hariKerja: number[]`.
- [ ] Export every type from `packages/shared/src/index.ts` without importing backend-only Prisma types.
- [ ] Write a compile-oriented test importing representative types from `@new-reminder/shared` and asserting a valid `User`/`Reminder` object can be assigned.
- [ ] Run `pnpm --filter web run typecheck` and confirm the new package is resolvable before touching production consumers.

### Task 2: Migrate Internal Domain Records

**Files:**
- Modify: `apps/api/src/domain/db/types.ts`
- Modify: `apps/api/src/domain/repositories/user.repository.ts`
- Modify: `apps/api/src/domain/repositories/reminder.repository.ts`
- Modify: `apps/api/src/domain/repositories/team.repository.ts`
- Modify: `apps/api/src/domain/repositories/auto-resend.repository.ts`
- Modify: `apps/api/src/domain/repositories/leave.repository.ts`
- Modify: `apps/api/src/domain/db/facades/user.ts`
- Modify: `apps/api/src/domain/db/facades/reminder.ts`
- Modify: `apps/api/src/domain/modules/scheduler.ts`
- Modify: `apps/api/src/domain/interfaces/whatsapp/message.controller.ts`
- Modify: `apps/api/src/domain/services/followup-message.service.ts`
- Modify: `apps/api/src/domain/services/reminder-eligibility.service.ts`
- Modify: `apps/api/src/domain/queues/reminder-queue.ts`
- Modify: `apps/api/src/domain/web/routes/users.ts`
- Modify: `apps/api/src/domain/web/routes/reminders.ts`
- Modify: `apps/api/src/domain/web/routes/ops.ts`
- Test: `test/followup-message.service.test.ts`
- Test: `test/reminder-eligibility.test.ts`
- Test: `test/database-reminder.test.js`
- Test: `test/reliability.test.js`
- Test: `test/unit/scheduler-team.test.ts`
- Test: `test/unit/user.repository.test.ts`
- Test: `test/integration/user.repository.test.ts`

- [ ] First update fixtures/tests to the desired camelCase shape and run the focused tests to observe the expected failures.
- [ ] Rename fields in `db/types.ts`: `UserRow`, `ReminderDefinition`, `TeamRecord`, `TeamMemberRecord`, `ReminderCompletionRecord`, `AttendanceLogRecord`, `AutoResendRecord`, and `LeaveRecord`.
- [ ] Simplify repository mapping functions while preserving JSON parsing, date serialization, legacy fallbacks, and Prisma field names.
- [ ] Change `updateUserSetting` keys and all callers to `reminderPagi`, `reminderSore`, `hariKerja`, `maxFollowups`, and `isActive`.
- [ ] Update scheduler, WhatsApp controller, queue, services, and routes to use camelCase internal properties; do not change business rules.
- [ ] Run focused backend tests and `pnpm --filter api run lint`; fix only migration-related failures.

### Task 3: Add Boundary Mappers and Response Schemas

**Files:**
- Modify: `apps/api/src/domain/web/mappers.ts`
- Modify: `apps/api/src/domain/web/routes/deliveries.ts`
- Modify: `apps/api/src/domain/web/routes/reminders.ts`
- Modify: `apps/api/src/domain/web/routes/users.ts`
- Modify: `apps/api/src/domain/web/routes/teams.ts`
- Modify: `apps/api/src/domain/web/routes/leaves.ts`
- Modify: `apps/api/src/domain/web/routes/notifications.ts`
- Modify: `apps/api/src/domain/web/routes/auth.ts`
- Modify: `apps/api/src/domain/web/routes/ops.ts`
- Test: `test/integration/web-error-handler.test.ts`
- Test: Create focused contract tests under `test/integration/` for deliveries, reminders, users, teams, and notifications.

- [ ] Add explicit mappers returning shared types: `mapDelivery`, `mapDeliveryFailure`, `mapReminder`, `mapUser`, `mapTeam`, `mapTeamMember`, and update `mapNotificationOut`.
- [ ] Serialize dates to ISO strings and `hariKerja` to numeric arrays in mappers.
- [ ] Ensure delivery and failure routes map every raw Prisma row before `reply.send`.
- [ ] Convert POST/PATCH route body schemas and handler reads to camelCase.
- [ ] Add response schemas for every changed GET endpoint and mutation acknowledgement, with required fields and `additionalProperties: false`.
- [ ] Add integration assertions that camelCase fields exist and snake_case fields are absent from response payloads.
- [ ] Run focused integration tests and `pnpm --filter api run lint`.

### Task 4: Migrate Frontend Consumers

**Files:**
- Modify: `apps/web/src/pages/Deliveries.tsx`
- Modify: `apps/web/src/pages/Reminders.tsx`
- Modify: `apps/web/src/pages/ReminderDetail.tsx`
- Modify: `apps/web/src/pages/Teams.tsx`
- Modify: `apps/web/src/pages/TeamDetail.tsx`
- Modify: `apps/web/src/pages/Users.tsx`
- Modify: `apps/web/src/pages/Leaves.tsx`
- Modify: `apps/web/src/pages/Overview.tsx`
- Modify: `apps/web/src/pages/Schedule.tsx`
- Modify: `apps/web/src/api.ts`
- Test: Update/add affected `apps/web/src/**/*.test.{ts,tsx}`.

- [ ] Replace local API entity interfaces with imports from `@new-reminder/shared` where the response shape matches.
- [ ] Rename all user/team/leave field reads to camelCase.
- [ ] Change reminder and user POST/PATCH JSON payloads to camelCase and send `hariKerja` as `number[]`.
- [ ] Keep `parseDaysJson` tolerant of existing strings while migrating callers to arrays; remove string-only assumptions only after all API consumers are migrated.
- [ ] Add smoke tests for at least login/session handling, deliveries rendering, and user/reminder payload field names.
- [ ] Run `pnpm --filter web run typecheck`, `pnpm --filter web run lint`, and `pnpm --filter web run test`.

### Task 5: Documentation and Contract Review

**Files:**
- Modify: `docs/api.md`
- Test: all relevant backend and frontend suites.

- [ ] Update API examples and field tables to camelCase request/response names, including `hariKerja: number[]`.
- [ ] Remove stale snake_case examples only for endpoints migrated by this change.
- [ ] Search source and docs for migrated API fields and inspect remaining matches to distinguish database mappings from public contracts.
- [ ] Run `pnpm test`, `pnpm --filter api run lint`, `pnpm --filter web run typecheck`, `pnpm --filter web run lint`, `pnpm --filter web run test`, `pnpm --filter api run build`, `pnpm --filter web run build`, and `git diff --check`.
- [ ] Review the final diff and verify no unrelated pre-existing files were modified.

## Execution Notes

- Use a red-green cycle for each new mapper/schema contract test: write the failing assertion, run it, implement the smallest change, rerun, then refactor.
- Do not run migrations: this change affects TypeScript/API serialization, not Prisma schema.
- Do not commit unless explicitly requested by the user.
