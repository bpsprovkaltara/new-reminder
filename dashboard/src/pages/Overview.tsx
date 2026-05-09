import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

type OverviewData = {
  date: string;
  stats: {
    totalUsers: number;
    activeUsers: number;
    onLeaveToday: number;
    completionSummary: Array<{ reminderId: string; title: string; count: number }>;
  };
  activeReminders: Array<{ id: string; title: string; time: string; target: string }>;
  inactiveReminderCount: number;
  totalReminders: number;
  deliveryCounts: Record<string, number>;
  recentFailures: Array<{
    id: string;
    phone: string;
    reminderId: string;
    status: string;
    lastError: string | null;
    skipReason: string | null;
    updatedAt: string;
  }>;
};

export function OverviewPage({ onOpenReminder }: { onOpenReminder: (id: string) => void }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await api<OverviewData>('/api/v1/overview'));
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="err">{error}</p>;
  if (!data) return <p className="muted">{busy ? 'Memuat…' : 'Tidak ada data.'}</p>;

  const statuses = ['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED'];

  return (
    <div>
      <h1>Ringkasan</h1>
      <p className="muted">
        Tanggal operasi: <strong>{data.date}</strong>
      </p>
      <div className="grid2">
        <div className="card">
          <div className="muted">Pengguna</div>
          <div>
            Aktif: <strong>{data.stats.activeUsers}</strong> / {data.stats.totalUsers}
          </div>
          <div className="muted">Cuti hari ini: {data.stats.onLeaveToday}</div>
        </div>
        <div className="card">
          <div className="muted">Reminder</div>
          <div>
            Aktif: <strong>{data.activeReminders.length}</strong>
          </div>
          <div>
            Nonaktif: <strong>{data.inactiveReminderCount}</strong> (total definisi: {data.totalReminders})
          </div>
        </div>
      </div>

      <h2>Pengiriman hari ini (per status)</h2>
      <div className="card">
        <table>
          <tbody>
            {statuses.map((s) => (
              <tr key={s}>
                <th>{s}</th>
                <td>{data.deliveryCounts[s] ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Konfirmasi hadir hari ini</h2>
      <div className="card">
        {data.stats.completionSummary.length === 0 ? (
          <p className="muted">Belum ada data.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Reminder</th>
                <th>Jumlah</th>
              </tr>
            </thead>
            <tbody>
              {data.stats.completionSummary.map((r) => (
                <tr key={r.reminderId}>
                  <td>{r.title}</td>
                  <td>{r.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Reminder aktif</h2>
      <div className="card">
        {data.activeReminders.length === 0 ? (
          <p className="muted">Tidak ada reminder aktif.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Judul</th>
                <th>Jam</th>
                <th>Target</th>
              </tr>
            </thead>
            <tbody>
              {data.activeReminders.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a
                      href={`#reminder/${encodeURIComponent(r.id)}`}
                      onClick={(ev) => {
                        ev.preventDefault();
                        onOpenReminder(r.id);
                      }}
                    >
                      {r.id}
                    </a>
                  </td>
                  <td>{r.title}</td>
                  <td>{r.time}</td>
                  <td>{r.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Kegagalan / skip terbaru</h2>
      <div className="card">
        {data.recentFailures.length === 0 ? (
          <p className="muted">Tidak ada baris gagal/skip terbaru.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Waktu</th>
                <th>Status</th>
                <th>Nomor</th>
                <th>Reminder</th>
                <th>Alasan</th>
              </tr>
            </thead>
            <tbody>
              {data.recentFailures.map((f) => (
                <tr key={f.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{new Date(f.updatedAt).toLocaleString('id-ID')}</td>
                  <td>{f.status}</td>
                  <td>{f.phone}</td>
                  <td>{f.reminderId}</td>
                  <td>{f.lastError || f.skipReason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <button type="button" className="primary" onClick={() => void load()} disabled={busy}>
        Muat ulang
      </button>
    </div>
  );
}
