import { type FormEvent, useCallback, useEffect, useState } from 'react';

type Overview = Record<string, unknown>;

function getCookie(name: string): string | undefined {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const csrf = getCookie('web_csrf');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string>),
  };
  const method = (init?.method ?? 'GET').toUpperCase();
  if (csrf && method !== 'GET' && method !== 'HEAD') {
    headers['x-csrf-token'] = csrf;
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const text = await res.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${res.status}: ${JSON.stringify(body)}`);
  }
  return body as T;
}

export function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await api<Overview>('/api/v1/overview');
      setOverview(data);
    } catch (e) {
      setOverview(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const me = await api<{ kind?: string }>('/api/v1/auth/me');
        if (me.kind === 'admin' || me.kind === 'apiKey') await loadOverview();
      } catch {
        /* not logged in */
      }
    })();
  }, [loadOverview]);

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      await loadOverview();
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
      setOverview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ fontFamily: 'system-ui,sans-serif', maxWidth: 720, margin: '2rem auto', padding: '0 1rem' }}>
      <h1 style={{ fontSize: '1.25rem' }}>Reminder operations</h1>
      {!overview ? (
        <form onSubmit={onLogin} style={{ display: 'grid', gap: 8, maxWidth: 320 }}>
          <label>
            Email
            <input value={email} onChange={(ev) => setEmail(ev.target.value)} type="email" required style={{ width: '100%' }} />
          </label>
          <label>
            Password
            <input
              value={password}
              onChange={(ev) => setPassword(ev.target.value)}
              type="password"
              required
              style={{ width: '100%' }}
            />
          </label>
          <button type="submit" disabled={busy}>
            {busy ? '…' : 'Login'}
          </button>
        </form>
      ) : (
        <div>
          <p style={{ marginBottom: 8 }}>Overview loaded.</p>
          <button type="button" onClick={() => void onLogout()} disabled={busy}>
            Logout
          </button>
          <button type="button" onClick={() => void loadOverview()} disabled={busy} style={{ marginLeft: 8 }}>
            Refresh
          </button>
          <pre style={{ marginTop: 16, background: '#111', color: '#eee', padding: 12, overflow: 'auto' }}>
            {JSON.stringify(overview, null, 2)}
          </pre>
        </div>
      )}
      {error ? <p style={{ color: 'crimson', marginTop: 12 }}>{error}</p> : null}
    </div>
  );
}
