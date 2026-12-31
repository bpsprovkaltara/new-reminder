import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AppShell } from '@/components/ui/app-shell'
import { SidebarAccount } from '@/components/ui/sidebar-account'
import { usePersistedCollapsed } from '@/hooks/use-persisted-collapsed'
import {
  CalendarDays,
  CalendarOff,
  ClipboardList,
  Clock3,
  LayoutDashboard,
  ListChecks,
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
import { AppBreadcrumb } from './AppBreadcrumb'
import { NewRemindersMark } from './NewRemindersMark'
import { NewRemindersWordmark } from './NewRemindersWordmark'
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
  const { me } = useRouteContext({ from: '/_authenticated' })
  const isAdmin = me.kind === 'admin'
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedCollapsed(
    'sidebar-collapsed',
  )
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

  const account = (collapsed: boolean) => (
    <SidebarAccount
      name={isAdmin ? me.email || 'Admin' : me.keyId}
      roleLabel={isAdmin ? 'Admin' : 'Kunci API'}
      // Not a router link: the server ends the session, then may continue to Accounts.
      signOutHref="/auth/sso/logout"
      collapsed={collapsed}
    />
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
      logo={<NewRemindersWordmark className="h-9" />}
      collapsedLogo={
        <>
          <NewRemindersMark className="size-7" />
          <span className="sr-only">New Reminders</span>
        </>
      }
      sidebarFooter={account(sidebarCollapsed)}
      mobileSidebarFooter={account(false)}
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