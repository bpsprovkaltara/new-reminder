import React, {
  Component,
  type ErrorInfo,
  type ReactNode,
  type FormEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';

import {
  Alert,
  AlertDescription,
  AlertTitle,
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
  Separator,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  StatusBadge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@bpsprovkaltara/design-system';
import {
  CalendarDays,
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Copy,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  MessageCircleMore,
  RefreshCcw,
  ShieldCheck,
  TriangleAlert,
  Users,
  UsersRound,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from './api';
import { waStatusDotClass, waStatusTone } from './lib/status-tone';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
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
                {'\n\n'}
                {this.state.error.stack}
              </pre>
            </AlertDescription>
          </Alert>
        </div>
      );
    }
    return this.props.children;
  }
}

const AuditPage          = lazy(() => import('./pages/Audit').then(m => ({ default: m.AuditPage })));
const DeliveriesPage     = lazy(() => import('./pages/Deliveries').then(m => ({ default: m.DeliveriesPage })));
const HolidaysPage       = lazy(() => import('./pages/Holidays').then(m => ({ default: m.HolidaysPage })));
const LeavesPage         = lazy(() => import('./pages/Leaves').then(m => ({ default: m.LeavesPage })));
const OverviewPage       = lazy(() => import('./pages/Overview').then(m => ({ default: m.OverviewPage })));
const ReminderDetailPage = lazy(() => import('./pages/ReminderDetail').then(m => ({ default: m.ReminderDetailPage })));
const RemindersPage      = lazy(() => import('./pages/Reminders').then(m => ({ default: m.RemindersPage })));
const SchedulePage       = lazy(() => import('./pages/Schedule').then(m => ({ default: m.SchedulePage })));
const SettingsPage       = lazy(() => import('./pages/Settings').then(m => ({ default: m.SettingsPage })));
const UsersPage          = lazy(() => import('./pages/Users').then(m => ({ default: m.UsersPage })));
const TeamsPage          = lazy(() => import('./pages/Teams').then(m => ({ default: m.TeamsPage })));
const TeamDetailPage     = lazy(() => import('./pages/TeamDetail').then(m => ({ default: m.TeamDetailPage })));

type Me = { kind: 'admin'; id?: string; email?: string } | { kind: 'apiKey'; keyId?: string };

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
  | { view: 'settings' };

type NavView = Exclude<Route['view'], 'reminder' | 'team'>;

type NavItem = { key: NavView; href: `/${string}`; label: string; icon: React.ElementType };
type WhatsAppStatus = 'connected' | 'disconnected' | 'unreachable' | 'unknown' | null;
type WhatsAppStatusDetail = {
  whatsapp: WhatsAppStatus;
  reconnectAttempts: number;
  adminPhone: string | null;
  pairing: {
    enabled: boolean;
    phone: string | null;
    code: string | null;
    generatedAt: string | null;
  };
};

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
};

function formatStatusTime(value: Date | null) {
  if (!value) return 'Belum pernah dicek';
  return value.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDateTime(value: string | null) {
  if (!value) return '-';
  return new Date(value).toLocaleString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getWhatsAppStatusMeta(status: WhatsAppStatus) {
  if (status === 'connected') {
    return {
      label: 'Tersambung',
      shortLabel: 'WA Aktif',
      description: 'Worker web berhasil membaca koneksi WhatsApp dan bot sedang online.',
      tone: waStatusTone('connected'),
      dotClassName: waStatusDotClass('connected'),
      Icon: Wifi,
    };
  }

  if (status === 'disconnected') {
    return {
      label: 'Terputus',
      shortLabel: 'WA Off',
      description: 'Server merespons, tetapi koneksi WhatsApp bot sedang tidak aktif atau logout.',
      tone: waStatusTone('disconnected'),
      dotClassName: waStatusDotClass('disconnected'),
      Icon: WifiOff,
    };
  }

  if (status === 'unreachable') {
    return {
      label: 'Tidak terjangkau',
      shortLabel: 'WA Gangguan',
      description: 'Status WhatsApp tidak bisa dipastikan karena endpoint status gagal dihubungi.',
      tone: waStatusTone('unreachable'),
      dotClassName: waStatusDotClass('unreachable'),
      Icon: TriangleAlert,
    };
  }

  if (status === 'unknown') {
    return {
      label: 'Tidak diketahui',
      shortLabel: 'WA Unknown',
      description: 'Worker merespons, tetapi format status WhatsApp belum dikenali.',
      tone: waStatusTone('unknown'),
      dotClassName: waStatusDotClass('unknown'),
      Icon: TriangleAlert,
    };
  }

  return {
    label: 'Memeriksa',
    shortLabel: 'WA…',
    description: 'Dashboard belum selesai memuat status WhatsApp terbaru.',
    tone: waStatusTone('checking'),
    dotClassName: waStatusDotClass('checking'),
    Icon: MessageCircleMore,
  };
}

function parseRoute(): Route {
  const raw = (window.location.pathname.replace(/^\/+/, '') || 'overview');
  const [pathPart, queryPart = ''] = (raw + (window.location.search || '')).split('?');
  const parts = (pathPart ?? '').split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart || window.location.search);
  if (parts[0] === 'reminder' && parts[1]) return { view: 'reminder', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'team' && parts[1]) return { view: 'team', id: decodeURIComponent(parts[1]) };
  const v = parts[0] === undefined || parts[0] === '' ? 'overview' : parts[0];
  if (v === 'overview' || v === '') return { view: 'overview' };
  if (v === 'deliveries') {
    const status = params.get('status')?.trim() || undefined;
    return status ? { view: 'deliveries', status } : { view: 'deliveries' };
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
    return { view: v };
  return { view: 'overview' };
}

function SidebarNavItem({
  item,
  isActive,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const link = (
    <a
      href={item.href}
      onClick={onNavigate}
      aria-current={isActive ? 'page' : undefined}
      aria-label={collapsed ? item.label : undefined}
      className={cn(
        'dashboard-sidebar__link flex w-full items-center rounded-md text-sm font-medium transition-colors outline-none',
        'focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar',
        collapsed ? 'dashboard-sidebar__link--collapsed justify-center px-2 py-2.5' : 'dashboard-sidebar__link--expanded justify-start gap-3 px-3 py-2.5 text-left',
        isActive
          ? 'dashboard-sidebar__link--active bg-sidebar-active font-semibold text-white'
          : 'dashboard-sidebar__link--inactive text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-foreground',
      )}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      {!collapsed ? <span className="truncate">{item.label}</span> : null}
    </a>
  );
  if (collapsed) {
    return (
      <div className="dashboard-sidebar__item w-full">
        <Tooltip>
          <TooltipTrigger asChild>{link}</TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>
            {item.label}
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }
  return <div className="dashboard-sidebar__item w-full">{link}</div>;
}

type SidebarContentProps = {
  collapsed: boolean;
  monitoringItems: NavItem[];
  operationalItems: NavItem[];
  route: Route;
  userInitial: string;
  userLabel: string;
  busy: boolean;
  onNavigate: (key: string) => void;
  onLogout: () => void;
  onToggleCollapse?: () => void;
  onClose?: () => void;
};

function SidebarContent({
  collapsed,
  monitoringItems,
  operationalItems,
  route,
  userInitial,
  userLabel,
  busy,
  onNavigate,
  onLogout,
  onToggleCollapse,
  onClose,
}: SidebarContentProps) {
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {/* Brand header */}
      <div
        className={cn(
          'flex shrink-0 border-b border-sidebar-hover/40',
          collapsed
            ? 'flex-col items-stretch gap-1 px-2 py-2'
            : 'h-14 flex-row items-center justify-between px-4',
        )}
      >
        {collapsed ? (
          <div className="flex w-full justify-center">
            <span className="flex size-7 items-center justify-center rounded-md bg-sidebar-active/15 text-xs font-bold text-sidebar-active">
              RO
            </span>
          </div>
        ) : (
          <span className="font-display text-base font-semibold tracking-tight text-sidebar-foreground">
            Reminder Ops
          </span>
        )}
        <div className={cn('flex items-center gap-1', collapsed && 'w-full justify-center')}>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex size-7 items-center justify-center rounded-md text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-foreground"
              aria-label="Tutup menu"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="flex size-7 items-center justify-center rounded-md text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-foreground"
              aria-label={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
            >
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>

      {/* Nav groups */}
      <nav className="dashboard-sidebar__nav min-h-0 flex-1 overflow-y-auto px-2 py-3" aria-label="Navigasi utama">
        <div className="dashboard-sidebar__group">
          {!collapsed && (
            <p className="px-3 pb-1 pt-0 text-[10px] font-semibold uppercase tracking-widest text-sidebar-muted/70">
              Pemantauan
            </p>
          )}
          {monitoringItems.map((item) => (
            <SidebarNavItem
              key={item.key}
              item={item}
              isActive={route.view === item.key}
              collapsed={collapsed}
              onNavigate={() => onNavigate(item.key)}
            />
          ))}
        </div>

        <Separator className="my-3 bg-sidebar-hover/50" />

        <div className="dashboard-sidebar__group">
          {!collapsed && (
            <p className="px-3 pb-1 pt-0 text-[10px] font-semibold uppercase tracking-widest text-sidebar-muted/70">
              Operasional
            </p>
          )}
          {operationalItems.map((item) => (
            <SidebarNavItem
              key={item.key}
              item={item}
              isActive={
                route.view === item.key
                || (item.key === 'reminders' && route.view === 'reminder')
                || (item.key === 'teams' && route.view === 'team')
              }
              collapsed={collapsed}
              onNavigate={() => onNavigate(item.key)}
            />
          ))}
        </div>
      </nav>

      {/* Footer: user + logout */}
      <div className="shrink-0 border-t border-sidebar-hover/40 p-2">
        {!collapsed ? (
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-active text-[10px] font-bold text-white">
              {userInitial}
            </div>
            <span className="flex-1 truncate text-xs text-sidebar-muted">{userLabel}</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onLogout}
                  disabled={busy}
                  className="rounded p-1 text-sidebar-muted transition-colors hover:text-destructive disabled:opacity-50"
                  aria-label="Keluar"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                Keluar
              </TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="flex w-full flex-col items-center gap-1">
            <div className="flex size-7 items-center justify-center rounded-full bg-sidebar-active text-[10px] font-bold text-white">
              {userInitial}
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onLogout}
                  disabled={busy}
                  className="flex w-full items-center justify-center rounded-md py-1.5 text-sidebar-muted transition-colors hover:bg-sidebar-hover hover:text-destructive disabled:opacity-50"
                  aria-label="Keluar"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                {userLabel} · Keluar
              </TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
    </div>
  );
}

export function DashboardApp() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute());
  const [reminderIds, setReminderIds] = useState<string[]>([]);
  const [waStatus, setWaStatus] = useState<WhatsAppStatus>(null);
  const [waDetail, setWaDetail] = useState<WhatsAppStatusDetail | null>(null);
  const [waCheckedAt, setWaCheckedAt] = useState<Date | null>(null);
  const [waRefreshing, setWaRefreshing] = useState(false);
  const [waCodeCopied, setWaCodeCopied] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const refreshMe = useCallback(async () => {
    try {
      const m = await api<Me>('/api/v1/auth/me');
      setMe(m);
    } catch {
      setMe(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  const loadReminderIds = useCallback(async () => {
    try {
      const res = await api<{ reminders: { id: string }[] }>('/api/v1/reminders');
      setReminderIds(res.reminders.map((r) => r.id));
    } catch {
      setReminderIds([]);
    }
  }, []);

  const refreshWhatsAppStatus = useCallback(async () => {
    setWaRefreshing(true);
    try {
      const s = await api<WhatsAppStatusDetail>('/api/v1/status');
      setWaStatus(s.whatsapp);
      setWaDetail(s);
    } catch {
      setWaStatus('unreachable');
      setWaDetail({
        whatsapp: 'unreachable',
        reconnectAttempts: 0,
        adminPhone: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      });
    } finally {
      setWaCheckedAt(new Date());
      setWaRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    if (me) void loadReminderIds();
  }, [me, loadReminderIds]);

  useEffect(() => {
    if (!me) return;
    void refreshWhatsAppStatus();
    const id = setInterval(() => void refreshWhatsAppStatus(), 30_000);
    return () => clearInterval(id);
  }, [me, refreshWhatsAppStatus]);

  const copyPairingCode = useCallback(async () => {
    const code = waDetail?.pairing.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setWaCodeCopied(true);
      window.setTimeout(() => setWaCodeCopied(false), 1500);
    } catch {
      setWaCodeCopied(false);
    }
  }, [waDetail?.pairing.code]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('popstate', onHash);
    return () => window.removeEventListener('popstate', onHash);
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent | MediaQueryList) => {
      if (event.matches) setMobileSidebarOpen(false);
    };

    onChange(media);
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }

    media.addListener(onChange);
    return () => media.removeListener(onChange);
  }, []);

  function navigateHash(h: string) {
    const path = h.startsWith('/') ? h : `/${h}`;
    window.history.pushState({}, '', path === '/overview' ? '/' : path);
    setRoute(parseRoute());
    setMobileSidebarOpen(false);
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    setBusy(true);
    try {
      await api('/api/v1/auth/logout', { method: 'POST', body: '{}' });
      setMe(null);
      navigateHash('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const isAdmin = me?.kind === 'admin';

  const monitoringItems = useMemo<NavItem[]>(
    () => [
      { key: 'overview', href: '/', label: 'Ringkasan', icon: LayoutDashboard },
      { key: 'deliveries', href: '/deliveries', label: 'Pengiriman', icon: ClipboardList },
      { key: 'schedule', href: '/schedule', label: 'Jadwal', icon: Clock3 },
      ...(isAdmin ? [{ key: 'audit' as const, href: '/audit', label: 'Audit', icon: ShieldCheck }] : []),
    ],
    [isAdmin],
  );

  const operationalItems = useMemo<NavItem[]>(
    () => [
      { key: 'reminders', href: '/reminders', label: 'Reminder', icon: ListChecks },
      { key: 'users', href: '/users', label: 'Pengguna', icon: Users },
      { key: 'teams', href: '/teams', label: 'Tim Kerja', icon: UsersRound },
      { key: 'holidays', href: '/holidays', label: 'Hari Libur', icon: CalendarDays },
      { key: 'leaves', href: '/leaves', label: 'Cuti', icon: CalendarOff },
      ...(isAdmin ? [{ key: 'settings' as const, href: '/settings', label: 'API Keys', icon: KeyRound }] : []),
    ],
    [isAdmin],
  );

  if (!authChecked) {
    return (
      <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground shadow-sm">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <span>Memuat sesi dashboard…</span>
        </div>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
        <div className="w-full max-w-sm">
          <Card className="login-card w-full">
            <CardHeader className="space-y-1 px-6 pb-4 pt-6 text-center sm:px-8 sm:pb-5 sm:pt-8">
              <CardTitle className="font-display text-2xl text-foreground">Reminder Ops</CardTitle>
              <p className="text-sm text-muted-foreground">Masuk untuk mengelola pengingat</p>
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
    );
  }

  const userInitial = (me.kind === 'admin' ? me.email?.[0] : 'K')?.toUpperCase() ?? '?';
  const userLabel = me.kind === 'admin' ? (me.email ?? '') : `key ${me.keyId ?? ''}`;
  const waMeta = getWhatsAppStatusMeta(waStatus);

  const sharedSidebarProps = {
    monitoringItems,
    operationalItems,
    route,
    userInitial,
    userLabel,
    busy,
    onNavigate: navigateHash,
    onLogout: () => void onLogout(),
  };

  return (
    <>
      {/* ── Mobile sidebar drawer (below md only) ── */}
      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="flex w-sidebar-expanded flex-col border-r bg-sidebar p-0 text-sidebar-foreground shadow-xl md:hidden">
          <SheetHeader className="sr-only">
            <SheetTitle>Navigasi utama</SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col">
            <SidebarContent
              {...sharedSidebarProps}
              collapsed={false}
              onClose={() => setMobileSidebarOpen(false)}
            />
          </div>
        </SheetContent>
      </Sheet>

      <div
        className={cn(
          'dashboard-shell flex min-h-dvh flex-col bg-background',
          sidebarCollapsed
            ? 'dashboard-shell--sidebar-collapsed'
            : 'dashboard-shell--sidebar-expanded',
        )}
      >
        <div
          className={cn(
            'flex min-h-dvh flex-1 flex-col',
            'md:h-dvh md:min-h-0 md:max-h-dvh md:flex-row md:overflow-hidden',
          )}
        >
          <aside
            className={cn(
              'dashboard-shell__sidebar',
              'hidden md:sticky md:top-0 md:flex md:h-dvh md:min-h-0 md:shrink-0 md:flex-col md:items-stretch md:self-start md:overflow-hidden',
              'border-r border-sidebar-hover/40 bg-sidebar text-sidebar-foreground',
              'ease-in-out [transition-property:width]',
              sidebarCollapsed ? 'md:w-sidebar-collapsed' : 'md:w-sidebar-expanded',
            )}
          >
            <SidebarContent
              {...sharedSidebarProps}
              collapsed={sidebarCollapsed}
              onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
            />
          </aside>

          <div
            className={cn(
              'dashboard-shell__main',
              'flex min-h-0 min-w-0 flex-1 flex-col bg-background',
            )}
          >
            {/* Topbar */}
            <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b border-border/50 bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:px-6">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted md:hidden"
                aria-label="Buka menu"
              >
                <Menu className="h-5 w-5" />
              </button>

              <Breadcrumb>
                <BreadcrumbList>
                  {route.view === 'reminder' ? (
                    <>
                      <BreadcrumbItem>
                        <BreadcrumbLink href="/reminders" onClick={() => navigateHash('/reminders')}>
                          Reminder
                        </BreadcrumbLink>
                      </BreadcrumbItem>
                      <BreadcrumbSeparator />
                      <BreadcrumbItem>
                        <BreadcrumbPage className="font-medium font-mono text-sm">{route.id}</BreadcrumbPage>
                      </BreadcrumbItem>
                    </>
                  ) : route.view === 'team' ? (
                    <>
                      <BreadcrumbItem>
                        <BreadcrumbLink href="/teams" onClick={() => navigateHash('/teams')}>
                          Tim Kerja
                        </BreadcrumbLink>
                      </BreadcrumbItem>
                      <BreadcrumbSeparator />
                      <BreadcrumbItem>
                        <BreadcrumbPage className="font-medium font-mono text-sm">{route.id}</BreadcrumbPage>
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

              <div className="ml-auto flex items-center gap-2">
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        'flex items-center gap-2 rounded-full border border-border/60 bg-card/80 px-3 py-1 text-xs font-medium text-foreground/90 transition-colors',
                        'hover:bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                      )}
                      aria-label={`Status WhatsApp: ${waMeta.label}`}
                    >
                      <span className="relative flex h-2 w-2 shrink-0">
                        {waStatus === 'connected' && !waRefreshing ? (
                          <span
                            className={cn(
                              'absolute inset-0 animate-ping rounded-full opacity-60',
                              waMeta.dotClassName,
                            )}
                          />
                        ) : null}
                        <span className={cn('relative inline-flex h-2 w-2 rounded-full', waMeta.dotClassName)} />
                      </span>
                      <span>{waRefreshing ? 'Memeriksa…' : waMeta.shortLabel}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80 space-y-3">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold">Koneksi WhatsApp Bot</p>
                      <StatusBadge variant={waMeta.tone}>{waMeta.label}</StatusBadge>
                      <p className="text-sm text-muted-foreground">{waMeta.description}</p>
                    </div>

                    <div className="rounded-lg border bg-muted/30 p-3 text-xs">
                      <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2">
                        <span className="font-medium text-muted-foreground">Nomor bot</span>
                        <span className="font-semibold">{waDetail?.adminPhone ?? waDetail?.pairing.phone ?? '-'}</span>
                        <span className="font-medium text-muted-foreground">Reconnect</span>
                        <span className="font-semibold">{waDetail?.reconnectAttempts ?? 0}x</span>
                        <span className="font-medium text-muted-foreground">Terakhir dicek</span>
                        <span className="font-semibold">{formatStatusTime(waCheckedAt)}</span>
                      </div>
                    </div>

                    {waDetail?.pairing.enabled ? (
                      <>
                        <Separator />
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <p className="text-xs font-medium text-muted-foreground">Pairing code</p>
                              <p className="text-xs text-muted-foreground">
                                Dibuat {formatDateTime(waDetail.pairing.generatedAt)}
                              </p>
                            </div>
                            {waDetail.pairing.code ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void copyPairingCode()}
                              >
                                <Copy className="mr-2 h-4 w-4" />
                                {waCodeCopied ? 'Tersalin' : 'Salin'}
                              </Button>
                            ) : null}
                          </div>
                          <div className="rounded-md border bg-background px-3 py-2 font-mono text-lg font-semibold">
                            {waDetail.pairing.code ?? 'Belum tersedia'}
                          </div>
                        </div>
                      </>
                    ) : null}

                    <div className="flex items-center justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={waRefreshing}
                        onClick={() => void refreshWhatsAppStatus()}
                      >
                        <RefreshCcw className={cn('mr-2 h-4 w-4', waRefreshing && 'animate-spin')} />
                        {waRefreshing ? 'Memeriksa…' : 'Cek ulang'}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            </header>

            {/* Page content */}
            <main className="flex-1 overflow-y-auto p-4 md:p-6">
              <div className="mx-auto max-w-5xl">
                <ErrorBoundary>
                  <Suspense fallback={
                    <div className="flex flex-1 items-center justify-center py-20">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                    </div>
                  }>
                    {route.view === 'overview' ? (
                      <OverviewPage
                        onOpenReminder={(id) => navigateHash(`/reminder/${encodeURIComponent(id)}`)}
                        onOpenDeliveries={() => navigateHash('/deliveries?status=SKIPPED')}
                      />
                    ) : null}
                    {route.view === 'reminders' ? (
                      <RemindersPage
                        onOpenReminder={(id) => navigateHash(`/reminder/${encodeURIComponent(id)}`)}
                      />
                    ) : null}
                    {route.view === 'reminder' ? (
                      <ReminderDetailPage id={route.id} goList={() => navigateHash('/reminders')} />
                    ) : null}
                    {route.view === 'users' ? <UsersPage /> : null}
                    {route.view === 'teams' ? (
                      <TeamsPage onOpenTeam={(id) => navigateHash(`/team/${encodeURIComponent(id)}`)} />
                    ) : null}
                    {route.view === 'team' ? (
                      <TeamDetailPage id={route.id} goList={() => navigateHash('/teams')} />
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
                    {(route.view === 'audit' || route.view === 'settings') && !isAdmin ? (
                      <p className="text-sm text-destructive">Hanya sesi admin (bukan API key).</p>
                    ) : null}
                  </Suspense>
                </ErrorBoundary>
              </div>
            </main>
          </div>
        </div>
      </div>
    </>
  );
}
