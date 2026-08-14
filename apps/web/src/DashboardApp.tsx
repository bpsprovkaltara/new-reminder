import React, {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import type { ErrorInfo, ReactNode, FormEvent } from 'react'

import {
  Alert,
  AlertDescription,
  AlertTitle,
  AppShell,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  StatusBadge,
  cn,
} from '@bpsprovkaltara/design-system'
import {
  CalendarDays,
  CalendarOff,
  ClipboardList,
  Clock3,
  Copy,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  MessageCircleMore,
  RefreshCcw,
  ShieldCheck,
  TriangleAlert,
  Users,
  UsersRound,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { api } from './api'
import { waStatusDotClass, waStatusTone } from './lib/status-tone'
import { activeNavigationId, toNavigationGroups } from './lib/app-adapters'
import { renderDashboardLink } from './lib/dashboard-link'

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
        <div className="mx-auto max-w-2xl space-y-4 p-8">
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

const AuditPage = lazy(() =>
  import('./pages/Audit').then((m) => ({ default: m.AuditPage })),
)
const DeliveriesPage = lazy(() =>
  import('./pages/Deliveries').then((m) => ({ default: m.DeliveriesPage })),
)
const HolidaysPage = lazy(() =>
  import('./pages/Holidays').then((m) => ({ default: m.HolidaysPage })),
)
const LeavesPage = lazy(() =>
  import('./pages/Leaves').then((m) => ({ default: m.LeavesPage })),
)
const OverviewPage = lazy(() =>
  import('./pages/Overview').then((m) => ({ default: m.OverviewPage })),
)
const ReminderDetailPage = lazy(() =>
  import('./pages/ReminderDetail').then((m) => ({
    default: m.ReminderDetailPage,
  })),
)
const RemindersPage = lazy(() =>
  import('./pages/Reminders').then((m) => ({ default: m.RemindersPage })),
)
const SchedulePage = lazy(() =>
  import('./pages/Schedule').then((m) => ({ default: m.SchedulePage })),
)
const SettingsPage = lazy(() =>
  import('./pages/Settings').then((m) => ({ default: m.SettingsPage })),
)
const UsersPage = lazy(() =>
  import('./pages/Users').then((m) => ({ default: m.UsersPage })),
)
const TeamsPage = lazy(() =>
  import('./pages/Teams').then((m) => ({ default: m.TeamsPage })),
)
const TeamDetailPage = lazy(() =>
  import('./pages/TeamDetail').then((m) => ({ default: m.TeamDetailPage })),
)

type Me =
  | { kind: 'admin'; id?: string; email?: string }
  | { kind: 'apiKey'; keyId?: string }

type Route =
  | { view: 'overview' }
  | { view: 'reminders' }
  | { view: 'reminder'; id: string }
  | { view: 'users' }
  | { view: 'teams' }
  | { view: 'team'; id: string }
  | { view: 'deliveries'; status?: string }
  | { view: 'schedule' }
  | { view: 'holidays' }
  | { view: 'leaves' }
  | { view: 'audit' }
  | { view: 'settings' }

type NavView = Exclude<Route['view'], 'reminder' | 'team'>

type NavItem = {
  key: NavView
  href: `/${string}`
  label: string
  icon: React.ReactNode
}
type WhatsAppStatus =
  'connected' | 'disconnected' | 'unreachable' | 'unknown' | null
type WhatsAppStatusDetail = {
  whatsapp: WhatsAppStatus
  reconnectAttempts: number
  adminPhone: string | null
  pairing?: {
    enabled: boolean
    phone: string | null
    code: string | null
    generatedAt: string | null
  }
}

const PAGE_LABELS: Record<string, string> = {
  overview: 'Ringkasan',
  reminders: 'Reminder',
  reminder: 'Detail Reminder',
  users: 'Pengguna',
  teams: 'Tim Kerja',
  team: 'Detail Tim',
  deliveries: 'Riwayat Pengiriman',
  schedule: 'Jadwal',
  holidays: 'Hari Libur',
  leaves: 'Cuti',
  audit: 'Audit Log',
  settings: 'API Keys',
}

function formatStatusTime(value: Date | null) {
  if (!value) return 'Belum pernah dicek'
  return value.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function getWhatsAppStatusMeta(status: WhatsAppStatus) {
  if (status === 'connected') {
    return {
      label: 'Tersambung',
      shortLabel: 'WA Aktif',
      description:
        'Worker web berhasil membaca koneksi WhatsApp dan bot sedang online.',
      tone: waStatusTone('connected'),
      dotClassName: waStatusDotClass('connected'),
      Icon: Wifi,
    }
  }

  if (status === 'disconnected') {
    return {
      label: 'Terputus',
      shortLabel: 'WA Off',
      description:
        'Server merespons, tetapi koneksi WhatsApp bot sedang tidak aktif atau logout.',
      tone: waStatusTone('disconnected'),
      dotClassName: waStatusDotClass('disconnected'),
      Icon: WifiOff,
    }
  }

  if (status === 'unreachable') {
    return {
      label: 'Tidak terjangkau',
      shortLabel: 'WA Gangguan',
      description:
        'Status WhatsApp tidak bisa dipastikan karena endpoint status gagal dihubungi.',
      tone: waStatusTone('unreachable'),
      dotClassName: waStatusDotClass('unreachable'),
      Icon: TriangleAlert,
    }
  }

  if (status === 'unknown') {
    return {
      label: 'Tidak diketahui',
      shortLabel: 'WA Unknown',
      description:
        'Worker merespons, tetapi format status WhatsApp belum dikenali.',
      tone: waStatusTone('unknown'),
      dotClassName: waStatusDotClass('unknown'),
      Icon: TriangleAlert,
    }
  }

  return {
    label: 'Memeriksa',
    shortLabel: 'WA…',
    description: 'Dashboard belum selesai memuat status WhatsApp terbaru.',
    tone: waStatusTone('checking'),
    dotClassName: waStatusDotClass('checking'),
    Icon: MessageCircleMore,
  }
}

function parseRoute(): Route {
  const raw = window.location.pathname.replace(/^\/+/, '') || 'overview'
  const [pathPart, queryPart = ''] = (
    raw + (window.location.search || '')
  ).split('?')
  const parts = pathPart.split('/').filter(Boolean)
  const params = new URLSearchParams(queryPart || window.location.search)
  if (parts[0] === 'reminder' && parts[1])
    return { view: 'reminder', id: decodeURIComponent(parts[1]) }
  if (parts[0] === 'team' && parts[1])
    return { view: 'team', id: decodeURIComponent(parts[1]) }
  const v = parts[0] ?? 'overview'
  if (v === 'overview') return { view: 'overview' }
  if (v === 'deliveries') {
    const status = params.get('status')?.trim() || undefined
    return status ? { view: 'deliveries', status } : { view: 'deliveries' }
  }
  if (
    v === 'reminders' ||
    v === 'users' ||
    v === 'teams' ||
    v === 'schedule' ||
    v === 'holidays' ||
    v === 'leaves' ||
    v === 'audit' ||
    v === 'settings'
  )
    return { view: v }
  return { view: 'overview' }
}

export function DashboardApp() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [authChecked, setAuthChecked] = useState(false)
  const [me, setMe] = useState<Me | null>(null)
  const [route, setRoute] = useState<Route>(() => parseRoute())
  const [reminderIds, setReminderIds] = useState<string[]>([])
  const [waStatus, setWaStatus] = useState<WhatsAppStatus>(null)
  const [waDetail, setWaDetail] = useState<WhatsAppStatusDetail | null>(null)
  const [waCheckedAt, setWaCheckedAt] = useState<Date | null>(null)
  const [waRefreshing, setWaRefreshing] = useState(false)
  const [waCodeCopied, setWaCodeCopied] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const pairingCode = waDetail?.pairing?.code ?? null

  const refreshMe = useCallback(async () => {
    try {
      const m = await api<Me>('/api/v1/auth/me')
      setMe(m)
    } catch {
      setMe(null)
    } finally {
      setAuthChecked(true)
    }
  }, [])

  const loadReminderIds = useCallback(async () => {
    try {
      const res = await api<{ reminders: { id: string }[] }>(
        '/api/v1/reminders',
      )
      setReminderIds(res.reminders.map((r) => r.id))
    } catch {
      setReminderIds([])
    }
  }, [])

  const refreshWhatsAppStatus = useCallback(async () => {
    setWaRefreshing(true)
    try {
      const s = await api<WhatsAppStatusDetail>('/api/v1/status')
      setWaStatus(s.whatsapp)
      setWaDetail(s)
    } catch {
      setWaStatus('unreachable')
      setWaDetail({
        whatsapp: 'unreachable',
        reconnectAttempts: 0,
        adminPhone: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      })
    } finally {
      setWaCheckedAt(new Date())
      setWaRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refreshMe()
  }, [refreshMe])

  useEffect(() => {
    if (me) void loadReminderIds()
  }, [me, loadReminderIds])

  useEffect(() => {
    if (!me) return
    void refreshWhatsAppStatus()
    const id = setInterval(() => void refreshWhatsAppStatus(), 30_000)
    return () => clearInterval(id)
  }, [me, refreshWhatsAppStatus])

  const copyPairingCode = useCallback(async () => {
    if (!pairingCode) return
    try {
      await navigator.clipboard.writeText(pairingCode)
      setWaCodeCopied(true)
      window.setTimeout(() => setWaCodeCopied(false), 1500)
    } catch {
      setWaCodeCopied(false)
    }
  }, [pairingCode])

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('popstate', onHash)
    return () => window.removeEventListener('popstate', onHash)
  }, [])

  function navigateHash(h: string) {
    const path = h.startsWith('/') ? h : `/${h}`
    window.history.pushState({}, '', path === '/overview' ? '/' : path)
    setRoute(parseRoute())
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      await refreshMe()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function onLogout() {
    setBusy(true)
    try {
      await api('/api/v1/auth/logout', { method: 'POST', body: '{}' })
      setMe(null)
      navigateHash('/')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const isAdmin = me?.kind === 'admin'

  const monitoringItems = useMemo<NavItem[]>(
    () => [
       {
         key: 'overview',
         href: '/',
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
      ...(isAdmin
        ? [
            {
              key: 'audit' as const,
              href: '/audit' as const,
              label: 'Audit',
               icon: <ShieldCheck className="size-4" />,
            },
          ]
        : []),
    ],
    [isAdmin],
  )

  const operationalItems = useMemo<NavItem[]>(
    () => [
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
         key: 'teams',
         href: '/teams',
         label: 'Tim Kerja',
         icon: <UsersRound className="size-4" />,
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
      ...(isAdmin
        ? [
            {
              key: 'settings' as const,
              href: '/settings' as const,
              label: 'API Keys',
               icon: <KeyRound className="size-4" />,
            },
          ]
        : []),
    ],
    [isAdmin],
  )

  if (!authChecked) {
    return (
      <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground shadow-sm">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <span>Memuat sesi dashboard…</span>
        </div>
      </main>
    )
  }

  if (!me) {
    return (
      <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
        <div className="w-full max-w-sm">
          <Card className="login-card w-full">
            <CardHeader className="space-y-1 px-6 pb-4 pt-6 text-center sm:px-8 sm:pb-5 sm:pt-8">
              <CardTitle className="font-display text-2xl text-foreground">
                Reminder Ops
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Masuk untuk mengelola pengingat
              </p>
            </CardHeader>
            <CardContent className="px-6 pb-6 pt-0 sm:px-8 sm:pb-8">
              <form
                onSubmit={(e) => void onLogin(e)}
                className="flex flex-col gap-4"
                aria-label="Form login"
              >
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(ev) => setEmail(ev.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(ev) => setPassword(ev.target.value)}
                  />
                </div>
                {error ? (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                ) : null}
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy ? 'Memproses…' : 'Login'}
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </main>
    )
  }

  const userInitial =
    (me.kind === 'admin' ? me.email?.[0] : 'K')?.toUpperCase() ?? '?'
  const userLabel =
    me.kind === 'admin' ? (me.email ?? '') : `key ${me.keyId ?? ''}`
  const waMeta = getWhatsAppStatusMeta(waStatus)

  const groups = toNavigationGroups(
    monitoringItems,
    operationalItems,
  ) as React.ComponentProps<typeof AppShell>['groups']
  const footer = (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-active text-[10px] font-bold text-white">
        {userInitial}
      </div>
      <span className="min-w-0 flex-1 truncate text-xs text-sidebar-muted">
        {userLabel}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={busy}
        onClick={() => void onLogout()}
        aria-label="Keluar"
      >
        <LogOut className="h-4 w-4" />
      </Button>
    </div>
  )

  return (
    <AppShell
      groups={groups}
      activeId={activeNavigationId(route.view)}
      collapsed={sidebarCollapsed}
      onCollapsedChange={setSidebarCollapsed}
      onNavigate={(item) => {
        if (item.href) navigateHash(item.href)
      }}
      renderLink={renderDashboardLink}
      desktopBreakpoint="md"
      logo={
        <span className="font-display text-base font-semibold">
          Reminder Ops
        </span>
      }
      collapsedLogo={
        <span className="flex size-7 items-center justify-center rounded-md bg-sidebar-active/15 text-xs font-bold text-sidebar-active">
          RO
        </span>
      }
      sidebarFooter={footer}
      mobileSidebarFooter={footer}
      topbarStart={
        <Breadcrumb>
          <BreadcrumbList>
            {route.view === 'reminder' || route.view === 'team' ? (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink
                    href={route.view === 'reminder' ? '/reminders' : '/teams'}
                    onClick={(event) => {
                      event.preventDefault()
                      navigateHash(
                        route.view === 'reminder' ? '/reminders' : '/teams',
                      )
                    }}
                  >
                    {route.view === 'reminder' ? 'Reminder' : 'Tim Kerja'}
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage className="font-mono text-sm font-medium">
                    {route.id}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </>
            ) : (
              <BreadcrumbItem>
                <BreadcrumbPage className="font-medium">
                  {PAGE_LABELS[route.view] ?? route.view}
                </BreadcrumbPage>
              </BreadcrumbItem>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      }
      topbarEnd={
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Status WhatsApp: ${waMeta.label}`}
            >
              <span
                className={cn(
                  'mr-2 inline-flex h-2 w-2 rounded-full',
                  waMeta.dotClassName,
                )}
              />
              {waRefreshing ? 'Memeriksa…' : waMeta.shortLabel}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 space-y-3">
            <StatusBadge variant={waMeta.tone}>{waMeta.label}</StatusBadge>
            <p className="text-sm text-muted-foreground">
              {waMeta.description}
            </p>
            <p className="text-xs text-muted-foreground">
              Terakhir dicek: {formatStatusTime(waCheckedAt)}
            </p>
            {pairingCode ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyPairingCode()}
              >
                <Copy className="mr-2 h-4 w-4" />
                {waCodeCopied ? 'Tersalin' : 'Salin pairing code'}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={waRefreshing}
              onClick={() => void refreshWhatsAppStatus()}
            >
              <RefreshCcw
                className={cn('mr-2 h-4 w-4', waRefreshing && 'animate-spin')}
              />
              Cek ulang
            </Button>
          </PopoverContent>
        </Popover>
      }
      mainClassName="p-4 md:p-6"
    >
      <div className="mx-auto max-w-5xl">
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="flex justify-center py-20">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            }
          >
            {route.view === 'overview' ? (
              <OverviewPage
                onOpenReminder={(id) =>
                  navigateHash(`/reminder/${encodeURIComponent(id)}`)
                }
                onOpenDeliveries={() =>
                  navigateHash('/deliveries?status=SKIPPED')
                }
              />
            ) : null}
            {route.view === 'reminders' ? (
              <RemindersPage
                onOpenReminder={(id) =>
                  navigateHash(`/reminder/${encodeURIComponent(id)}`)
                }
              />
            ) : null}
            {route.view === 'reminder' ? (
              <ReminderDetailPage
                id={route.id}
                goList={() => navigateHash('/reminders')}
              />
            ) : null}
            {route.view === 'users' ? <UsersPage /> : null}
            {route.view === 'teams' ? (
              <TeamsPage
                onOpenTeam={(id) =>
                  navigateHash(`/team/${encodeURIComponent(id)}`)
                }
              />
            ) : null}
            {route.view === 'team' ? (
              <TeamDetailPage
                id={route.id}
                goList={() => navigateHash('/teams')}
              />
            ) : null}
            {route.view === 'deliveries' ? (
              <DeliveriesPage
                key={route.status ?? 'all'}
                reminderIds={reminderIds}
                initialStatus={route.status ?? ''}
              />
            ) : null}
            {route.view === 'schedule' ? <SchedulePage /> : null}
            {route.view === 'holidays' ? <HolidaysPage /> : null}
            {route.view === 'leaves' ? <LeavesPage /> : null}
            {route.view === 'audit' && isAdmin ? <AuditPage /> : null}
            {route.view === 'settings' && isAdmin ? <SettingsPage /> : null}
            {(route.view === 'audit' || route.view === 'settings') &&
            !isAdmin ? (
              <p className="text-sm text-destructive">
                Hanya sesi admin (bukan API key).
              </p>
            ) : null}
          </Suspense>
        </ErrorBoundary>
      </div>
    </AppShell>
  )
}
