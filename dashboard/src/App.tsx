import { type FormEvent, useCallback, useEffect, useState } from 'react';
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
  ) {
    return { view: v };
  }
  return { view: 'overview' };
}

export function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute());
  const [reminderIds, setReminderIds] = useState<string[]>([]);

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
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigateHash(h: string) {
    window.location.hash = h;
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

  if (!me) {
    return (
      <div className="app-shell">
        <main className="app-main">
          <h1>Reminder operations</h1>
          <form onSubmit={(e) => void onLogin(e)} className="card" style={{ maxWidth: 360 }}>
            <label>Email</label>
            <input value={email} onChange={(ev) => setEmail(ev.target.value)} type="email" required />
            <label style={{ marginTop: 8 }}>Password</label>
            <input value={password} onChange={(ev) => setPassword(ev.target.value)} type="password" required />
            <button type="submit" className="primary" style={{ marginTop: 12 }} disabled={busy}>
              {busy ? '…' : 'Login'}
            </button>
          </form>
          {error ? <p className="err">{error}</p> : null}
        </main>
      </div>
    );
  }

  const isAdmin = me.kind === 'admin';
  const nav = (
    <nav className="app-nav">
      <strong style={{ marginRight: 8 }}>Ops</strong>
      <a href="#overview" className={route.view === 'overview' ? 'active' : ''}>
        Ringkasan
      </a>
      <a href="#reminders" className={route.view === 'reminders' || route.view === 'reminder' ? 'active' : ''}>
        Reminder
      </a>
      <a href="#users" className={route.view === 'users' ? 'active' : ''}>
        User
      </a>
      <a href="#deliveries" className={route.view === 'deliveries' ? 'active' : ''}>
        Pengiriman
      </a>
      <a href="#schedule" className={route.view === 'schedule' ? 'active' : ''}>
        Jadwal
      </a>
      {isAdmin ? (
        <>
          <a href="#audit" className={route.view === 'audit' ? 'active' : ''}>
            Audit
          </a>
          <a href="#settings" className={route.view === 'settings' ? 'active' : ''}>
            API keys
          </a>
        </>
      ) : null}
      <span className="muted" style={{ marginLeft: 'auto' }}>
        {me.kind === 'admin' ? me.email : `API key ${me.keyId ?? ''}`}
      </span>
      <button type="button" onClick={() => void onLogout()} disabled={busy}>
        Keluar
      </button>
    </nav>
  );

  return (
    <div className="app-shell">
      {nav}
      <main className="app-main">
        {route.view === 'overview' ? (
          <OverviewPage onOpenReminder={(id) => navigateHash(`reminder/${encodeURIComponent(id)}`)} />
        ) : null}
        {route.view === 'reminders' ? (
          <RemindersPage onOpenReminder={(id) => navigateHash(`reminder/${encodeURIComponent(id)}`)} />
        ) : null}
        {route.view === 'reminder' ? (
          <ReminderDetailPage id={route.id} goList={() => navigateHash('reminders')} />
        ) : null}
        {route.view === 'users' ? <UsersPage /> : null}
        {route.view === 'deliveries' ? <DeliveriesPage reminderIds={reminderIds} /> : null}
        {route.view === 'schedule' ? <SchedulePage /> : null}
        {route.view === 'audit' && isAdmin ? <AuditPage /> : null}
        {route.view === 'settings' && isAdmin ? <SettingsPage /> : null}
        {(route.view === 'audit' || route.view === 'settings') && !isAdmin ? (
          <p className="err">Hanya sesi admin (bukan API key).</p>
        ) : null}
      </main>
    </div>
  );
}
