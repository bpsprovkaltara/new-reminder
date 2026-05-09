import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api } from '../api';

type KeyRow = { id: string; name: string; keyPrefix: string; scopes: unknown; createdAt: string };

export function SettingsPage() {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [scopeRead, setScopeRead] = useState(true);
  const [scopeWrite, setScopeWrite] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ keys: KeyRow[] }>('/api/v1/api-keys');
      setKeys(res.keys);
    } catch (e) {
      setKeys([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const scopes: string[] = [];
    if (scopeRead) scopes.push('read');
    if (scopeWrite) scopes.push('write');
    if (!scopes.length) {
      setError('Pilih minimal satu scope.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ key: string }>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), scopes }),
      });
      setRevealed(res.key);
      setNewName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    if (!confirm('Cabut API key ini?')) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (error && keys.length === 0 && !busy) return <p className="err">{error}</p>;

  return (
    <div>
      <h1>Pengaturan — API keys</h1>
      {error ? <p className="err">{error}</p> : null}
      {revealed ? (
        <div className="card err">
          <strong>Simpan sekarang — hanya ditampilkan sekali:</strong>
          <pre style={{ wordBreak: 'break-all', marginTop: 8 }}>{revealed}</pre>
          <button type="button" onClick={() => setRevealed(null)}>
            Saya sudah menyalin
          </button>
        </div>
      ) : null}

      <h2>Buat API key</h2>
      <form className="card" onSubmit={(e) => void onCreate(e)}>
        <label>Nama</label>
        <input value={newName} onChange={(ev) => setNewName(ev.target.value)} required />
        <div style={{ marginTop: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={scopeRead} onChange={(ev) => setScopeRead(ev.target.checked)} />
            read
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={scopeWrite} onChange={(ev) => setScopeWrite(ev.target.checked)} />
            write
          </label>
        </div>
        <button type="submit" className="primary" style={{ marginTop: 12 }} disabled={busy}>
          Buat
        </button>
      </form>

      <h2>Key aktif</h2>
      <div className="card">
        <button type="button" onClick={() => void load()} disabled={busy}>
          Refresh
        </button>
        <table style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th>Nama</th>
              <th>Prefix</th>
              <th>Scopes</th>
              <th>Dibuat</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td>
                <td>{k.keyPrefix}</td>
                <td>{JSON.stringify(k.scopes)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{new Date(k.createdAt).toLocaleString('id-ID')}</td>
                <td>
                  <button type="button" disabled={busy} onClick={() => void revoke(k.id)}>
                    Cabut
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
