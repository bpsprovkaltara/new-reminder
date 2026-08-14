# Frontend React Query Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Migrate dashboard data fetching from page-local `useEffect`/`useState` calls to React Query while preserving the existing custom routing and API security behavior.

**Architecture:** Add one SSR-safe `QueryClientProvider`, centralized query keys, and typed resource hooks that always call the existing `api<T>()` helper. Migrate pages incrementally by resource; mutations invalidate the affected list/detail queries. TanStack Router migration is explicitly out of scope for B1.

**Tech Stack:** React 19, `@tanstack/react-query` 5.101.2, TanStack Start, Vitest/jsdom, TypeScript.

**Spec:** No prior B1 spec exists. This plan is the approved B1 design and is based on the current endpoint usage in `apps/web/src/pages`.

## Global Constraints

- Preserve `api<T>()`, including CSRF headers, credentials, and 401 refresh handling.
- Create the QueryClient per render; do not introduce a module-level request cache.
- Keep `parseRoute`, `navigateHash`, and the current DashboardApp route contract unchanged.
- Use shared camelCase types from `@new-reminder/shared` where available.
- Do not add SSR query dehydration in B1; authenticated data remains client-side.
- Every migrated resource gets a focused hook test and web typecheck/lint/test verification.

## Tasks

### Task 1: Query infrastructure

**Files:**
- Create: `apps/web/src/lib/query-client.ts`
- Create: `apps/web/src/lib/query-keys.ts`
- Modify: `apps/web/src/routes/__root.tsx`
- Test: `apps/web/src/queries/query-test-utils.tsx`

- [ ] Add `makeQueryClient()` with `staleTime: 15_000`, `retry: 1`, `refetchOnWindowFocus: false`, and mutation retry disabled.
- [ ] Add resource query keys for auth, status, overview, reminders, teams, users, deliveries, schedule, holidays, leaves, audit logs, and API keys.
- [ ] Add `QueryClientProvider` to the root document using `useState(() => makeQueryClient())`.
- [ ] Add a test wrapper that creates an isolated QueryClient per test.
- [ ] Verify with `pnpm --filter web run typecheck` and `pnpm --filter web run build`.

### Task 2: Shared query hooks

**Files:**
- Create: `apps/web/src/queries/auth.ts`
- Create: `apps/web/src/queries/reminders.ts`
- Create: `apps/web/src/queries/teams.ts`
- Create: `apps/web/src/queries/users.ts`
- Create: `apps/web/src/queries/operations.ts`
- Create: `apps/web/src/queries/index.ts`
- Test: `apps/web/src/queries/*.test.tsx`

- [ ] Implement typed `useQuery` hooks for the existing GET endpoints.
- [ ] Implement mutation hooks for existing POST/PATCH/DELETE endpoints.
- [ ] Reuse `api<T>()`; do not duplicate fetch, refresh, or CSRF logic.
- [ ] Invalidate list/detail keys after successful mutations.
- [ ] Use `refetchInterval: 30_000` for WhatsApp status instead of the page-local interval.
- [ ] Test successful reads, mutation request methods, and invalidation behavior with mocked `fetch`.

### Task 3: Migrate DashboardApp and high-traffic pages

**Files:**
- Modify: `apps/web/src/DashboardApp.tsx`
- Modify: `apps/web/src/pages/Overview.tsx`
- Modify: `apps/web/src/pages/Reminders.tsx`
- Modify: `apps/web/src/pages/ReminderDetail.tsx`
- Modify: `apps/web/src/pages/Deliveries.tsx`

- [ ] Replace auth/status/reminder-id manual effects with query hooks.
- [ ] Replace list/detail loading callbacks with query data and mutation state.
- [ ] Preserve existing loading, error, toast, and navigation behavior.
- [ ] Ensure reminder mutations invalidate overview and reminder list/detail data.
- [ ] Add/adjust component tests for query-backed loading and mutation paths.

### Task 4: Migrate administration pages

**Files:**
- Modify: `apps/web/src/pages/Users.tsx`
- Modify: `apps/web/src/pages/Teams.tsx`
- Modify: `apps/web/src/pages/TeamDetail.tsx`
- Modify: `apps/web/src/pages/Leaves.tsx`
- Modify: `apps/web/src/pages/Holidays.tsx`
- Modify: `apps/web/src/pages/Settings.tsx`

- [ ] Replace list/detail effects with query hooks.
- [ ] Replace create/update/delete/bulk actions with mutations.
- [ ] Preserve query-string filters and existing form payloads.
- [ ] Invalidate the smallest relevant query prefix after each mutation.
- [ ] Run focused tests after each page group.

### Task 5: Migrate read-only pages and cleanup

**Files:**
- Modify: `apps/web/src/pages/Schedule.tsx`
- Modify: `apps/web/src/pages/Audit.tsx`
- Modify: `apps/web/src/api.ts` only if a shared response type is needed

- [ ] Replace schedule and audit manual fetch effects with query hooks.
- [ ] Remove dead `load` callbacks and duplicated request state from migrated pages.
- [ ] Confirm no business-data `api()` calls remain inside `useEffect` callbacks.
- [ ] Do not remove utility functions such as `parseDaysJson`, `weekdayMakassar`, or `addDaysYmd`.

### Task 6: Final verification

- [ ] Run `pnpm --filter web run typecheck`.
- [ ] Run `pnpm --filter web run lint`.
- [ ] Run `pnpm --filter web run test`.
- [ ] Run `pnpm --filter web run test:coverage` and report actual coverage output.
- [ ] Run `pnpm --filter web run build`.
- [ ] Run `git diff --check` and inspect the final diff for routing/API/security regressions.

## Definition of Done

- All dashboard business-data reads use React Query hooks.
- Mutations invalidate affected caches and retain existing user-facing behavior.
- Existing custom routing remains unchanged.
- Existing API helper security behavior remains unchanged.
- Web typecheck, lint, tests, coverage measurement, build, and diff checks are run with results reported.
