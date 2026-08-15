# B2 — TanStack Router File-Based Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the hand-rolled `window.location` router inside `DashboardApp.tsx` with real TanStack Router file-based routes; move views into route files (`src/pages/` deleted); move the `AppShell` into a pathless `_authenticated` layout route with router-level auth + admin guards; make Deliveries filters URL-driven via zod `validateSearch`.

**Architecture:** Strangler — `routes/$.tsx` (splat → `<DashboardApp/>`) stays a direct child of `__root` while routes migrate one path at a time under `_authenticated`. Each task deletes the migrated `pages/X.tsx` and the now-dead branch/lazy-import/`Route`-union entry from `DashboardApp.tsx`. Final task deletes `DashboardApp.tsx` and turns `$.tsx` into a NotFound.

**Tech Stack:** React 19, `@tanstack/react-router` 1.170.18, `@tanstack/react-start` 1.168.30, `@tanstack/react-router-ssr-query` 1.167.1, `@tanstack/react-query` 5.101.2, `zod ^4.4.0` (new explicit dep), Vitest/jsdom. SPA mode (`spa: { enabled: true }`) unchanged.

**Spec:** `docs/superpowers/specs/2026-08-15-frontend-tanstack-router-file-based-routing-design.md`.

## Global Constraints

- Preserve `api<T>()`, including CSRF headers, credentials, and 401 refresh handling.
- Single `QueryClient` hoisted into router `context` (SPA, no SSR request-leak concern).
- Never hand-edit `routeTree.gen.ts`; regenerate via `pnpm --filter web run generate-routes` after every route change.
- No API contract change (web-only); `docs/api.md` untouched.
- `/login` `redirect` search zod-validated `z.string().regex(/^\//)` (no open-redirect).
- Preserve existing detail URLs (`/reminder/$id`, `/team/$id` singular).
- Keep `apps/web/src/styles.css`, `apps/web/vite.config.ts` and other pre-existing working-tree changes untouched.
- Every task verifies with `pnpm --filter web run typecheck && lint && test`.

## Tasks

### Task 0: Scaffold — router context hoist + zod dep + test util

**Files:**
- Modify: `apps/web/package.json`
- Modify: `apps/web/src/router.tsx`
- Modify: `apps/web/src/routes/__root.tsx`
- Create: `apps/web/src/test/router-test-utils.tsx`
- Test: `apps/web/src/test/router-test-utils.test.tsx`

- [ ] Add `zod ^4.4.0` to `apps/web/package.json` dependencies; run `pnpm install`.
- [ ] Phase-0 compat check: `@tanstack/react-router` 1.170.18 + `react-start` 1.168.30 (typecheck/build smoke).
- [ ] `getRouter({ context: { queryClient: makeQueryClient() }, scrollRestoration: true, defaultPreload: 'intent', defaultPreloadStaleTime: 0 })`.
- [ ] `RootDocument` reads `queryClient` from `useRouterContext()` for `QueryClientProvider` (drop `useState`).
- [ ] Add `renderWithRouter({ initialEntries, queryClient? })` (memory history + generated `routeTree` + `RouterProvider` + `QueryClientProvider`).
- [ ] Test the util renders the router and navigates `initialEntries`.
- [ ] Verify: `pnpm --filter web run typecheck && lint && test && build`.

### Task 1: Layout route + login + shell extraction + first leaf child

**Files:**
- Create: `apps/web/src/routes/_authenticated.tsx`
- Create: `apps/web/src/routes/login.tsx`
- Create: `apps/web/src/components/AuthenticatedShell.tsx`
- Create: `apps/web/src/components/AppBreadcrumb.tsx`
- Create: `apps/web/src/components/WaStatusPopover.tsx`
- Modify: `apps/web/src/lib/dashboard-link.tsx`
- Modify: `apps/web/src/lib/app-adapters.ts`
- Modify: `apps/web/src/routes/schedule.tsx` (first child, read-only, no outbound links)
- Delete: `apps/web/src/pages/Schedule.tsx` + dead `DashboardApp` branch/lazy-import/`Route` entry
- Test: `apps/web/src/test/auth-guard.test.tsx`, `apps/web/src/lib/dashboard-link.test.tsx`

- [ ] `_authenticated.beforeLoad`: `fetchQuery(me)` → null ⇒ `throw redirect({ to: '/login', search: { redirect: location.href } })`; return `{ me }`.
- [ ] `pendingComponent` = "Memuat sesi dashboard…" spinner card.
- [ ] `component` = `AuthenticatedShell` (extracted `AppShell` + `<Outlet/>` + `<AppBreadcrumb/>` + `<WaStatusPopover/>` + logout footer + `ErrorBoundary`).
- [ ] `routes/login.tsx` (outside layout): login card, `useLogin()`, zod-validated `redirect` search, success ⇒ invalidate `me` ⇒ `navigate({ to: redirect ?? '/' })`.
- [ ] `dashboard-link.tsx` → TanStack `<Link to={item.href}>`.
- [ ] Migrate `Schedule` view into `routes/schedule.tsx` (`staticData: { label: 'Jadwal' }`); delete `pages/Schedule.tsx` + dead `DashboardApp` branch.
- [ ] Tests: `auth-guard` (unauthed → `/login` + redirect param; authed → context.me; admin non-admin behavior), `dashboard-link` renders `<Link>`.
- [ ] `tsr generate`; verify typecheck/lint/test.

### Task 2: Read-only leaves

**Files:**
- Create: `apps/web/src/routes/holidays.tsx`
- Create: `apps/web/src/routes/leaves.tsx`
- Create: `apps/web/src/routes/audit.tsx`
- Create: `apps/web/src/routes/settings.tsx`
- Create: `apps/web/src/routes/users.tsx`
- Delete: `apps/web/src/pages/{Holidays,Leaves,Audit,Settings,Users}.tsx` + dead `DashboardApp` branches

- [ ] Move each view into its route file (`staticData.label`).
- [ ] `audit` + `settings` leaf `beforeLoad: ({ context }) => context.me?.kind !== 'admin' && throw redirect({ to: '/' })`.
- [ ] Delete migrated `pages/*` + each dead `DashboardApp` branch (imports + conditional + `Route` union + `PAGE_LABELS` as applicable).
- [ ] `tsr generate`; extend `auth-guard.test.tsx` for admin guard (non-admin → `/`).
- [ ] Verify.

### Task 3: Reminders list + detail pair (together so mutual `<Link>`/`useNavigate` typechecks)

**Files:**
- Create: `apps/web/src/routes/reminders.tsx`
- Create: `apps/web/src/routes/reminder.$id.tsx`
- Delete: `apps/web/src/pages/{Reminders,ReminderDetail}.tsx` + dead `DashboardApp` branches

- [ ] `onOpenReminder` → `<Link to="/reminder/$id" params={{ id }}>`; `goList` → `useNavigate({ to: '/reminders' })`.
- [ ] `staticData`: `{ label: 'Reminder' }` (list), `{ label: 'Detail Reminder', parentTo: '/reminders' }` (detail).
- [ ] Delete `pages/Reminders.tsx`, `pages/ReminderDetail.tsx` + dead `DashboardApp` branches.
- [ ] `tsr generate`; verify.

### Task 4: Teams list + detail pair

**Files:**
- Create: `apps/web/src/routes/teams.tsx`
- Create: `apps/web/src/routes/team.$id.tsx`
- Delete: `apps/web/src/pages/{Teams,TeamDetail}.tsx` + dead `DashboardApp` branches

- [ ] `onOpenTeam` → `<Link to="/team/$id" params={{ id }}>`; `goList` → `useNavigate({ to: '/teams' })`.
- [ ] `staticData`: `{ label: 'Tim Kerja' }`, `{ label: 'Detail Tim', parentTo: '/teams' }`.
- [ ] Delete `pages/Teams.tsx`, `pages/TeamDetail.tsx` + dead `DashboardApp` branches.
- [ ] `tsr generate`; verify.

### Task 5: Deliveries (URL-driven search)

**Files:**
- Create: `apps/web/src/routes/deliveries.index.tsx`
- Delete: `apps/web/src/pages/Deliveries.tsx` + dead `DashboardApp` branch (incl. `reminderIds` plumbing)

- [ ] zod `validateSearch` for `status/date/reminderId/phone` (`z.string().optional()`).
- [ ] Filter bar mutates URL via `navigate({ to: '/deliveries', search: (prev) => ({ ...prev, status }) })`; page reads `Route.useSearch()`.
- [ ] Pagination `cursor`/`take` stays page-local.
- [ ] `staticData: { label: 'Riwayat Pengiriman' }`.
- [ ] Delete `pages/Deliveries.tsx` + dead `DashboardApp` branch (`reminderIds` becomes local to the route via `useReminders`).
- [ ] Tests: `apps/web/src/routes/deliveries.index.test.tsx` (search parse, filter→URL, extra keys stripped).
- [ ] `tsr generate`; verify.

### Task 6: Overview (index) — links now resolve

**Files:**
- Modify: `apps/web/src/routes/index.tsx`
- Delete: `apps/web/src/pages/Overview.tsx` + dead `DashboardApp` branch

- [ ] Replace `<DashboardApp/>` with the Overview view (`staticData: { label: 'Ringkasan' }`).
- [ ] `onOpenReminder` → `<Link to="/reminder/$id" params={{ id }}>`; `onOpenDeliveries` → `<Link to="/deliveries" search={{ status: 'SKIPPED' }}>` (routes exist from Tasks 3 & 5).
- [ ] Delete `pages/Overview.tsx` + dead `DashboardApp` branch (now empty).
- [ ] `tsr generate`; verify.

### Task 7: Cleanup + docs + coverage

**Files:**
- Modify: `apps/web/src/routes/$.tsx`
- Delete: `apps/web/src/DashboardApp.tsx`
- Modify: `apps/web/vitest.config.ts`
- Modify: `apps/web/README.md`
- Modify: `CHANGELOG.md`

- [ ] `$.tsx` → styled `<NotFound/>` (nest under `_authenticated` so authed users get a styled 404).
- [ ] Delete `DashboardApp.tsx`; ensure no remaining refs to `DashboardApp`/`pages/`.
- [ ] Add new guard/layout/`router-test-utils`/`deliveries.index` files to `vitest.config.ts` `coverage.include`.
- [ ] `tsr generate`; run `pnpm --filter web run test:coverage` (≥80% on listed files, measured).
- [ ] Update `apps/web/README.md` routing snippet; add `CHANGELOG.md` entry.
- [ ] Full verify: `pnpm --filter web run typecheck && lint && test && test:coverage && build`; `git diff --check` clean; manual `pnpm dev:web` smoke reported.