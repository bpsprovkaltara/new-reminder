import React, {
  Component,
  type ErrorInfo,
  type ReactNode,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';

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
        <div style={{ padding: 32, fontFamily: 'monospace' }}>
          <h2 style={{ color: 'red' }}>Render Error</h2>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {this.state.error.message}
            {'\n\n'}
            {this.state.error.stack}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@bpsprovkaltara/design-system';
import {
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { api } from './api';
import { AuditPage } from './pages/Audit';
import { DeliveriesPage } from './pages/Deliveries';
import { OverviewPage } from './pages/Overview';
import { ReminderDetailPage } from './pages/ReminderDetail';
import { RemindersPage } from './pages/Reminders';
import { SchedulePage } from './pages/Schedule';
import { SettingsPage } from './pages/Settings';
import { UsersPage } from './pages/Users';

type Me = { kind: 'admin'; id?: string; email?: string } | { kind: 'apiKey'; keyId?: string };

type Route =
  | { view: 'overview' }
  | { view: 'reminders' }
  | { view: 'reminder'; id: string }
  | { view: 'users' }
  | { view: 'deliveries' }
  | { view: 'schedule' }
  | { view: 'audit' }
  | { view: 'settings' };

type NavItem = { key: string; label: string; icon: React.ElementType };

const PAGE_LABELS: Record<string, string> = {
  overview: 'Ringkasan',
  reminders: 'Reminder',
  reminder: 'Detail Reminder',
  users: 'Pengguna',
  deliveries: 'Riwayat Pengiriman',
  schedule: 'Jadwal',
  audit: 'Audit Log',
  settings: 'API Keys',
};

function parseRoute(): Route {
  const raw = (window.location.hash.slice(1) || 'overview').replace(/^\/+/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] === 'reminder' && parts[1]) return { view: 'reminder', id: decodeURIComponent(parts[1]) };
  const v = parts[0] ?? 'overview';
  if (
    v === 'overview' ||
    v === 'reminders' ||
    v === 'users' ||
    v === 'deliveries' ||
    v === 'schedule' ||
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
  onClick,
}: {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
  onClick: () => void;
}) {
  const Icon = item.icon;
  const btn = (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center rounded-md text-sm font-medium transition-colors',
        collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2',
        isActive
          ? 'bg-primary text-primary-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {!collapsed && item.label}
    </button>
  );
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{btn}</TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {item.label}
        </TooltipContent>
      </Tooltip>
    );
  }
  return btn;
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
    <>
      {/* Brand header */}
      <div
        className={cn(
          'flex h-14 shrink-0 items-center border-b',
          collapsed ? 'justify-center px-2' : 'justify-between px-4',
        )}
      >
        {!collapsed && (
          <span className="font-display text-base font-semibold tracking-tight text-primary">
            Reminder Ops
          </span>
        )}
        <div className="flex items-center gap-1">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Tutup menu"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
            >
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>

      {/* Nav groups */}
      <nav className="flex flex-1 flex-col overflow-y-auto px-2 py-3">
        <div className="space-y-0.5">
          {!collapsed && (
            <p className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
              Pemantauan
            </p>
          )}
          {monitoringItems.map((item) => (
            <SidebarNavItem
              key={item.key}
              item={item}
              isActive={route.view === item.key}
              collapsed={collapsed}
              onClick={() => onNavigate(item.key)}
            />
          ))}
        </div>

        <Separator className="my-3" />

        <div className="space-y-0.5">
          {!collapsed && (
            <p className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
              Operasional
            </p>
          )}
          {operationalItems.map((item) => (
            <SidebarNavItem
              key={item.key}
              item={item}
              isActive={route.view === item.key || (item.key === 'reminders' && route.view === 'reminder')}
              collapsed={collapsed}
              onClick={() => onNavigate(item.key)}
            />
          ))}
        </div>
      </nav>

      {/* Footer: user + logout */}
      <div className="shrink-0 border-t p-2">
        {!collapsed ? (
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
              {userInitial}
            </div>
            <span className="flex-1 truncate text-xs text-muted-foreground">{userLabel}</span>
            <button
              type="button"
              onClick={onLogout}
              disabled={busy}
              className="rounded p-1 text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
              aria-label="Keluar"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onLogout}
                disabled={busy}
                className="flex w-full items-center justify-center rounded-md py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive disabled:opacity-50"
                aria-label="Keluar"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              Keluar
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </>
  );
}

export function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute());
  const [reminderIds, setReminderIds] = useState<string[]>([]);
  const [waStatus, setWaStatus] = useState<'connected' | 'disconnected' | 'unreachable' | null>(null);
  const [waCheckedAt, setWaCheckedAt] = useState<Date | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const refreshMe = useCallback(async () => {
    try {
      const m = await api<Me>('/api/v1/auth/me');
      setMe(m);
    } catch {
      setMe(null);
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

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    if (me) void loadReminderIds();
  }, [me, loadReminderIds]);

  useEffect(() => {
    if (!me) return;
    const fetch = async () => {
      try {
        const s = await api<{ whatsapp: string }>('/api/v1/status');
        setWaStatus(s.whatsapp as 'connected' | 'disconnected' | 'unreachable');
      } catch {
        setWaStatus('unreachable');
      }
      setWaCheckedAt(new Date());
    };
    void fetch();
    const id = setInterval(() => void fetch(), 30_000);
    return () => clearInterval(id);
  }, [me]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigateHash(h: string) {
    window.location.hash = h;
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
      navigateHash('overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const isAdmin = me?.kind === 'admin';

  const monitoringItems = useMemo<NavItem[]>(
    () => [
      { key: 'overview', label: 'Ringkasan', icon: LayoutDashboard },
      { key: 'deliveries', label: 'Pengiriman', icon: ClipboardList },
      { key: 'schedule', label: 'Jadwal', icon: Clock3 },
      ...(isAdmin ? [{ key: 'audit', label: 'Audit', icon: ShieldCheck }] : []),
    ],
    [isAdmin],
  );

  const operationalItems = useMemo<NavItem[]>(
    () => [
      { key: 'reminders', label: 'Reminder', icon: ListChecks },
      { key: 'users', label: 'Pengguna', icon: Users },
      ...(isAdmin ? [{ key: 'settings', label: 'API Keys', icon: KeyRound }] : []),
    ],
    [isAdmin],
  );

  if (!me) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
        <Card className="w-full max-w-md shadow-sm">
          <CardHeader>
            <CardTitle className="font-display text-2xl text-primary">Reminder Ops</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void onLogin(e)} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  value={email}
                  onChange={(ev) => setEmail(ev.target.value)}
                  type="email"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  value={password}
                  onChange={(ev) => setPassword(ev.target.value)}
                  type="password"
                  required
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? 'Memproses…' : 'Login'}
              </Button>
            </form>
            {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}
          </CardContent>
        </Card>
      </div>
    );
  }

  const userInitial = (me.kind === 'admin' ? me.email?.[0] : 'K')?.toUpperCase() ?? '?';
  const userLabel = me.kind === 'admin' ? (me.email ?? '') : `key ${me.keyId ?? ''}`;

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
    <div className="flex min-h-dvh bg-muted/30">
      {/* ── Desktop sidebar — sticky in flex flow, pushes content ── */}
      <aside
        style={{
          width: sidebarCollapsed ? '4rem' : '16rem',
          transition: 'width 300ms ease-in-out',
        }}
        className="hidden lg:sticky lg:top-0 lg:flex lg:h-dvh lg:shrink-0 lg:flex-col lg:border-r lg:bg-background"
      >
        <SidebarContent
          {...sharedSidebarProps}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        />
      </aside>

      {/* ── Mobile sidebar — overlay ── */}
      {mobileSidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r bg-background shadow-xl lg:hidden">
            <SidebarContent
              {...sharedSidebarProps}
              collapsed={false}
              onClose={() => setMobileSidebarOpen(false)}
            />
          </aside>
        </>
      )}

      {/* ── Content shell ── */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:px-6">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted lg:hidden"
            aria-label="Buka menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbPage className="font-medium">
                  {PAGE_LABELS[route.view] ?? route.view}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <div className="ml-auto flex items-center gap-2">
            <div
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-1"
              title={waCheckedAt ? `Dicek ${waCheckedAt.toLocaleTimeString('id-ID')}` : 'Belum dicek'}
            >
              <span
                className={cn('h-1.5 w-1.5 rounded-full', {
                  'bg-green-500': waStatus === 'connected',
                  'bg-red-500': waStatus === 'disconnected',
                  'bg-yellow-400': waStatus === 'unreachable',
                  'bg-gray-300': waStatus === null,
                })}
              />
              <span className="text-xs text-muted-foreground">
                {waStatus === 'connected' ? 'WA OK' : waStatus === 'disconnected' ? 'WA Off' : 'WA…'}
              </span>
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 p-4 lg:p-6">
          <div className="mx-auto max-w-5xl">
            <ErrorBoundary>
              {route.view === 'overview' ? (
                <OverviewPage
                  onOpenReminder={(id) => navigateHash(`reminder/${encodeURIComponent(id)}`)}
                />
              ) : null}
              {route.view === 'reminders' ? (
                <RemindersPage
                  onOpenReminder={(id) => navigateHash(`reminder/${encodeURIComponent(id)}`)}
                />
              ) : null}
              {route.view === 'reminder' ? (
                <ReminderDetailPage id={route.id} goList={() => navigateHash('reminders')} />
              ) : null}
              {route.view === 'users' ? <UsersPage /> : null}
              {route.view === 'deliveries' ? (
                <DeliveriesPage reminderIds={reminderIds} />
              ) : null}
              {route.view === 'schedule' ? <SchedulePage /> : null}
              {route.view === 'audit' && isAdmin ? <AuditPage /> : null}
              {route.view === 'settings' && isAdmin ? <SettingsPage /> : null}
              {(route.view === 'audit' || route.view === 'settings') && !isAdmin ? (
                <p className="text-sm text-destructive">Hanya sesi admin (bukan API key).</p>
              ) : null}
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </div>
  );
}
