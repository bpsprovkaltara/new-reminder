import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

type LogRow = {
  id: string;
  actorAdminId: string | null;
  actorApiKeyId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
};

export function AuditPage() {
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ logs: LogRow[] }>('/api/v1/audit-logs');
      setLogs(res.logs);
    } catch (e) {
      setLogs([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="err">{error}</p>;

  return (
    <div>
      <h1>Audit log</h1>
      <button type="button" style={{ marginBottom: 12 }} onClick={() => void load()} disabled={busy}>
        Refresh
      </button>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Waktu</th>
              <th>Aksi</th>
              <th>Target</th>
              <th>ID target</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{new Date(l.createdAt).toLocaleString('id-ID')}</td>
                <td>{l.action}</td>
                <td>{l.targetType}</td>
                <td>{l.targetId ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
