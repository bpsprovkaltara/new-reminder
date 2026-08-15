# B2 — TanStack Router File-Based Routing Migration (Design)

**Date:** 2026-08-15
**Status:** Approved (brainstorming checkpoints 1–3)

## Problem

`apps/web` runs on TanStack Start + file-based routing scaffolding (`routes/__root.tsx`, `routeTree.gen.ts`, `router.tsx`, `tanstackStart({ spa: { enabled: true } })`), but all real multi-page routing is hand-rolled inside `apps/web/src/DashboardApp.tsx`:

- `parseRoute()` reads `window.location.pathname` + `search` manually.
- `useState<Route>` + `popstate` listener + `navigateHash()` (raw `history.pushState`).
- A ~700-line component that owns the `AppShell` (sidebar, breadcrumb, WA-status popover, logout) and renders 12 `lazy()`-loaded pages via `route.view === 'X' ? <Page/> : null`.
- Both `routes/index.tsx` and `routes/$.tsx` simply delegate to `<DashboardApp/>`.

The result: no real router semantics (typed links, URL-driven filters, per-route code splitting, router-level guards, back/forward).

## Target

Replace the hand-rolled router with real TanStack Router **file-based routes**:

- Views co-locate into `routes/*.tsx`; `apps/web/src/pages/*` is deleted.
- The `AppShell` moves into a pathless `_authenticated` layout route with router-level auth via `beforeLoad`.
- `/login` becomes a standalone chromeless route (redirect target when unauthenticated).
- Admin-only pages (`/audit`, `/settings`) get leaf `beforeLoad` guards.
- Deliveries filters (`status`/`date`/`reminderId`/`phone`) become URL search params via zod `validateSearch`.
- Existing detail URLs are preserved (`/reminder/$id`, `/team/$id` singular).

## Decisions (approved)

| # | Decision | Choice |
| --- | --- | --- |
| 1 | Scope | **Menyeluruh** — views move into route files; `src/pages/` deleted; pages rewritten to `useParams`/`useSearch`/`useNavigate`/`<Link>`; navigation callback props (`onOpenReminder`, `onOpenTeam`, `goList`) removed. |
| 2 | Auth model | **`_authenticated` pathless layout + `/login` route.** `beforeLoad` awaits `queryClient.fetchQuery(me)` via router context (`@tanstack/react-router-ssr-query`); null ⇒ `redirect` to `/login` with `redirect` search; admin leaves redirect to `/` when `me.kind !== 'admin'`. |
| 3 | Deliveries filters | **URL-driven** all four filters via zod `validateSearch`; pagination `cursor`/`take` stays page-local. |
| 4 | Execution strategy | **Strangler incremental** — `$.tsx` (splat → `<DashboardApp/>`) stays a **direct child of `__root`** (not under `_authenticated`) while routes migrate one path at a time; final task deletes `DashboardApp` and turns `$.tsx` into a NotFound. |
| 5 | Detail URL shape | Keep `/reminder/$id`, `/team/$id` (singular) to preserve bookmarks/deep-links/refresh. |
| 6 | Admin routes | `/audit` + `/settings` stay top-level paths (no `_admin` sub-layout; only two pages). |
| 7 | Search validation lib | **Add `zod ^4.4.0` explicitly** to `apps/web/package.json` (matches hoisted 4.4.3; currently undeclared/transitive only). Used for `validateSearch` (deliveries) and `/login` `redirect` validation (open-redirect guard: `z.string().regex(/^\//)`). |

## Route tree

```
routes/
  __root.tsx              # UNCHANGED shape: HTML doc + QueryClientProvider + TooltipProvider + Toaster
  login.tsx               # /login  — chromeless login card, OUTSIDE _authenticated
  _authenticated.tsx      # pathless layout: beforeLoad auth + AppShell + <Outlet/>
  index.tsx               # /                 → Overview          (migrated LAST — links to reminder/$id + deliveries)
  reminders.tsx           # /reminders        → Reminders list
  reminder.$id.tsx        # /reminder/$id     → ReminderDetail
  users.tsx               # /users
  teams.tsx               # /teams
  team.$id.tsx            # /team/$id         → TeamDetail
  deliveries.index.tsx    # /deliveries       → Deliveries (zod validateSearch)
  schedule.tsx            # /schedule
  holidays.tsx            # /holidays
  leaves.tsx              # /leaves
  audit.tsx               # /audit            → admin beforeLoad guard
  settings.tsx            # /settings         → admin beforeLoad guard
  $.tsx                   # transitional: <DashboardApp/> fallback → final: NotFound
```

## Architecture

### Router context / query client

`makeQueryClient()` creation hoists from `__root`'s `useState` into `router.tsx`:

```ts
export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    context: { queryClient: makeQueryClient() },
  })
  return router
}
```

`RootDocument` reads the same instance via `useRouterContext()` for `QueryClientProvider` (single instance; SPA mode ⇒ no SSR request-leak concern).

### Auth flow

```ts
// _authenticated.tsx
beforeLoad: async ({ context, location }) => {
  const me = await context.queryClient.fetchQuery({
    queryKey: queryKeys.me,
    queryFn: fetchMeOrNull, // api<Me>('/api/v1/auth/me'), null on failure
  })
  if (!me) throw redirect({ to: '/login', search: { redirect: location.href } })
  return { me } // merged into context for children
}
pendingComponent: SessionPending   // "Memuat sesi dashboard…" spinner card
component: AuthenticatedShell      // AppShell + <Outlet/>
```

Admin leaves:
```ts
beforeLoad: ({ context }) => {
  if (context.me?.kind !== 'admin') throw redirect({ to: '/' })
}
```

`/login`: `useLogin()`; success ⇒ invalidate `me` ⇒ `navigate({ to: redirect ?? '/' })` where `redirect` is zod-validated `z.string().regex(/^\//).optional()` (no open-redirect).

### Shell extraction

`DashboardApp`'s AppShell (sidebar groups, breadcrumb, WA popover, logout footer) moves into `src/components/AuthenticatedShell.tsx` (+ `AppBreadcrumb.tsx`, `WaStatusPopover.tsx`). Nav groups from a static config; `activeId` from `useMatch`; `onNavigate` → `useNavigate`; `renderDashboardLink` becomes a TanStack `<Link to={item.href}>`. `dashboard-link.tsx` and `app-adapters.ts` remain on the vitest 80% coverage list.

### Per-route pattern (views co-located)

```tsx
// routes/reminder.$id.tsx
export const Route = createFileRoute('/reminder/$id')({
  staticData: { label: 'Detail Reminder', parentTo: '/reminders' },
  component: ReminderDetailPage,
})
function ReminderDetailPage() {
  const { id } = Route.useParams()
  const navigate = useNavigate()
  // …view body from pages/ReminderDetail.tsx…
  // goList → navigate({ to: '/reminders' })
}
```

The manual `lazy(() => import('./pages/X'))` imports are dropped; file-based routes are per-route code-split by TanStack Router.

### Strangler mechanics

`$.tsx` remains a **direct child of `__root`** (a pathless layout only wraps its own children). Migrated paths (children of `_authenticated`) win by specificity; unmigrated paths fall to the splat → old `<DashboardApp/>` (own shell + own login card) — no double shell, no premature login redirect. Each migration task deletes the migrated `pages/X.tsx` AND the now-dead branch/lazy-import/`Route`-union entry from `DashboardApp.tsx` (avoids dangling imports).

Migration order respects typed-link dependencies (a route must exist before a `<Link to>` points at it):

1. Scaffold (`router.tsx`, `__root`, test util)
2. `_authenticated` + `/login` + shell + `dashboard-link` `<Link>`; first child = `schedule` (leaf, no outbound links)
3. Read-only leaves: `holidays`, `leaves`, `audit`, `settings`, `users`
4. Pair: `reminders` + `reminder.$id`
5. Pair: `teams` + `team.$id`
6. `deliveries.index` (zod search)
7. `index` → Overview (its links to `/reminder/$id` + `/deliveries` now exist)
8. Cleanup: `$.tsx` → NotFound (under `_authenticated`), delete `DashboardApp.tsx`, docs, coverage, full verify

### Deliveries search (zod)

```tsx
const deliveriesSearchSchema = z.object({
  status: z.string().optional(),
  date: z.string().optional(),
  reminderId: z.string().optional(),
  phone: z.string().optional(),
})
export const Route = createFileRoute('/deliveries/')({
  validateSearch: (search) => deliveriesSearchSchema.parse(search),
  component: DeliveriesPage,
})
```

Filter bar mutates URL via `navigate({ to: '/deliveries', search: (prev) => ({ ...prev, status }) })`; page reads `Route.useSearch()`. Overview's "lihat SKIPPED" deep-link → `<Link to="/deliveries" search={{ status: 'SKIPPED' }}>`.

## Data flow / error handling

- Route loaders stay thin; all data fetching remains in `queries/*` hooks (React Query). No SSR data hydration is added.
- Each route may set `pendingComponent`/`errorComponent`; the existing `ErrorBoundary` from `DashboardApp` moves into `AuthenticatedShell` wrapping `<Outlet/>`.
- SPA `beforeLoad` adds one `/auth/me` round-trip before the authed shell renders (pending spinner — matches today's `!authChecked` UX).

## Testing

- New `src/test/router-test-utils.tsx`: `renderWithRouter({ initialEntries, queryClient? })` — memory history + generated `routeTree` + `RouterProvider` in `QueryClientProvider`; tested itself.
- `src/test/auth-guard.test.tsx`: `_authenticated` beforeLoad (unauthed → `/login` + redirect param), admin guard (`/audit`, `/settings`, non-admin → `/`).
- `src/routes/deliveries.index.test.tsx`: search parse, filter→URL mutation, extra keys rejected.
- `src/lib/dashboard-link.test.tsx`: renders `<Link>` inside router (keeps 80% coverage gate).
- Existing query/DS/adapter tests stay router-agnostic and green (no test currently renders a page component directly).
- `routeTree.gen.ts` regenerated via `pnpm --filter web run generate-routes` after every route change; never hand-edited.
- Add the new guard/layout/`router-test-utils`/`deliveries.index` files to `vitest.config.ts` `coverage.include` (80% measured, not a global gate).

## Verification / DoD

- Per task: `pnpm --filter web run typecheck && lint && test`.
- Final: `test:coverage` (≥80% on listed files) + `pnpm --filter web run build` (SPA prerender + static `.output/public` unchanged) + `git diff --check` clean.
- No API contract change (web-only) ⇒ `docs/api.md` untouched.
- `apps/web/README.md` routing snippet + `CHANGELOG.md` updated.
- Auth/CSRF/401-refresh/`credentials` behavior preserved (`api<T>()` untouched).

## Risks

- Router `1.170.18` vs `react-start 1.168.30` minor skew — Phase-0 compat check.
- Static SPA serving via Start SPA mode must keep serving client routes (verified by `pnpm --filter web run build`).