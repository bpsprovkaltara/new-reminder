import { Component, useCallback, useState } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AppShell } from '@/components/ui/app-shell'
import { Button } from '@/components/ui/button'
import {
  CalendarDays,
  CalendarOff,
  ClipboardList,
  Clock3,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react'
import {
  Outlet,
  useMatches,
  useNavigate,
  useRouteContext,
  useRouterState,
} from '@tanstack/react-router'
import {
  activeNavigationIdFromPath,
  toNavigationGroups,
} from '../lib/app-adapters'
import { renderDashboardLink } from '../lib/dashboard-link'
import { fadeIn } from '../lib/motion'
import { useLogout } from '../queries'
import { AppBreadcrumb } from './AppBreadcrumb'
import { NewRemindersMark } from './NewRemindersMark'
import { WaStatusPopover } from './WaStatusPopover'

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: ReactNode }) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info)
  }
  render() {
    if (this.state.error) {
      return (
        <div className={`mx-auto max-w-2xl space-y-4 p-8 ${fadeIn}`}>
          <Alert variant="danger">
            <AlertTitle>Render Error</AlertTitle>
            <AlertDescription>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs">
                {this.state.error.message}
                {import.meta.env.DEV && this.state.error.stack
                  ? `\n\n${this.state.error.stack}`
                  : null}
              </pre>
            </AlertDescription>
          </Alert>
        </div>
      )
    }
    return this.props.children
  }
}

type NavItem = {
  key: string
  href: string
  label: string
  icon: ReactNode
}

const MONITORING_ITEMS: NavItem[] = [
  {
    key: 'overview',
    href: '/dashboard',
    label: 'Ringkasan',
    icon: <LayoutDashboard className="size-4" />,
  },
  {
    key: 'deliveries',
    href: '/deliveries',
    label: 'Pengiriman',
    icon: <ClipboardList className="size-4" />,
  },
  {
    key: 'schedule',
    href: '/schedule',
    label: 'Jadwal',
    icon: <Clock3 className="size-4" />,
  },
]

const ADMIN_MONITORING_ITEMS: NavItem[] = [
  {
    key: 'audit',
    href: '/audit',
    label: 'Audit',
    icon: <ShieldCheck className="size-4" />,
  },
]

const OPERATIONAL_ITEMS: NavItem[] = [
  {
    key: 'reminders',
    href: '/reminders',
    label: 'Reminder',
    icon: <ListChecks className="size-4" />,
  },
  {
    key: 'users',
    href: '/users',
    label: 'Pengguna',
    icon: <Users className="size-4" />,
  },
  {
    key: 'holidays',
    href: '/holidays',
    label: 'Hari Libur',
    icon: <CalendarDays className="size-4" />,
  },
  {
    key: 'leaves',
    href: '/leaves',
    label: 'Cuti',
    icon: <CalendarOff className="size-4" />,
  },
]

const ADMIN_OPERATIONAL_ITEMS: NavItem[] = [
  {
    key: 'settings',
    href: '/settings',
    label: 'Pengaturan',
    icon: <Settings className="size-4" />,
  },
]

export function AuthenticatedShell() {
  const navigate = useNavigate()
  const logout = useLogout()
  const { me } = useRouteContext({ from: '/_authenticated' })
  const isAdmin = me.kind === 'admin'
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  // Key the page wrapper by the committed leaf match, not `location`:
  // `location` changes when navigation starts, before the Outlet swaps
  // content, which would replay the animation on the outgoing page.
  const pageKey = useMatches({
    select: (matches) => matches[matches.length - 1]?.pathname ?? '',
  })

  const monitoringItems = isAdmin
    ? [...MONITORING_ITEMS, ...ADMIN_MONITORING_ITEMS]
    : MONITORING_ITEMS
  const operationalItems = isAdmin
    ? [...OPERATIONAL_ITEMS, ...ADMIN_OPERATIONAL_ITEMS]
    : OPERATIONAL_ITEMS

  const groups = toNavigationGroups(
    monitoringItems,
    operationalItems,
  ) as React.ComponentProps<typeof AppShell>['groups']

  const userInitial =
    (isAdmin ? (me.email || '').charAt(0) : 'K').toUpperCase() || '?'
  const userLabel = isAdmin ? (me.email || '') : `key ${me.keyId}`

  const onLogout = useCallback(() => {
    void logout
      .mutateAsync()
      .then(() => navigate({ to: '/login' }))
      .catch(() => {
        // Keep the session; matches the previous silent logout-failure path.
      })
  }, [logout, navigate])

  const footer = (
    <div
      className={
        sidebarCollapsed
          ? 'flex flex-col items-center gap-2 py-1'
          : 'flex items-center gap-2 px-2 py-1.5'
      }
    >
      <div
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-active text-[10px] font-bold text-white"
        title={userLabel}
        aria-hidden={sidebarCollapsed ? undefined : true}
      >
        {userInitial}
      </div>
      {!sidebarCollapsed ? (
        <span
          className={`min-w-0 flex-1 truncate text-xs text-sidebar-muted ${fadeIn}`}
        >
          {userLabel}
        </span>
      ) : (
        <span className="sr-only">{userLabel}</span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-sidebar-muted hover:bg-white/[0.06] hover:text-sidebar-foreground"
        disabled={logout.isPending}
        onClick={onLogout}
        aria-label="Keluar"
      >
        <LogOut className="h-4 w-4" />
      </Button>
    </div>
  )

  return (
    <AppShell
      groups={groups}
      activeId={activeNavigationIdFromPath(pathname)}
      collapsed={sidebarCollapsed}
      onCollapsedChange={setSidebarCollapsed}
      onNavigate={(item) => {
        if (item.href) void navigate({ href: item.href })
      }}
      renderLink={renderDashboardLink}
      desktopBreakpoint="md"
      logo={
        <span className="flex items-center gap-2 font-display text-base font-semibold">
          <NewRemindersMark className="size-7" />
          Reminder Ops
        </span>
      }
      collapsedLogo={
        <>
          <NewRemindersMark className="size-7" />
          <span className="sr-only">Reminder Ops</span>
        </>
      }
      sidebarFooter={footer}
      mobileSidebarFooter={footer}
      topbarStart={<AppBreadcrumb />}
      topbarEnd={<WaStatusPopover />}
      mainClassName="p-4 md:p-6"
    >
      <div className="mx-auto max-w-5xl">
        <ErrorBoundary>
          {/* T6: page content fades in on each route change; sidebar and
              topbar stay put. Keyed by pathname so search-param changes
              (filters, paging) do not remount the page. */}
          <div key={pageKey} className="animate-page-in">
            <Outlet />
          </div>
        </ErrorBoundary>
      </div>
    </AppShell>
  )
}