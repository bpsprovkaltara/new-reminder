import { useCallback, useEffect, useState } from 'react';
import { addDaysYmd, api, parseDaysJson, weekdayMakassar } from '../api';

type RemRow = {
  id: string;
  title: string;
  time: string;
  days: string;
  isActive: boolean;
};

export function SchedulePage() {
  const [serverDate, setServerDate] = useState('');
  const [reminders, setReminders] = useState<RemRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ date: string; reminders: RemRow[] }>('/api/v1/schedule/today');
      setServerDate(res.date);
      setReminders(res.reminders);
    } catch (e) {
      setReminders([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!serverDate && !error) return <p className="muted">{busy ? 'Memuat…' : '—'}</p>;
  if (error) return <p className="err">{error}</p>;

  const todayD = weekdayMakassar(new Date(`${serverDate}T12:00:00+08:00`));
  const tomorrowYmd = addDaysYmd(serverDate, 1);
  const tomorrowD = weekdayMakassar(new Date(`${tomorrowYmd}T12:00:00+08:00`));

  const active = reminders.filter((r) => r.isActive);
  const forDay = (d: number) =>
    active.filter((r) => {
      const days = parseDaysJson(r.days);
      return days.includes(d);
    });

  const todayList = forDay(todayD).sort((a, b) => a.time.localeCompare(b.time));
  const tomorrowList = forDay(tomorrowD).sort((a, b) => a.time.localeCompare(b.time));

  return (
    <div>
      <h1>Jadwal (hari aktif)</h1>
      <p className="muted">
        Tanggal server: <strong>{serverDate}</strong> — besok {tomorrowYmd}
      </p>
      <button type="button" style={{ marginBottom: 12 }} onClick={() => void load()} disabled={busy}>
        Refresh
      </button>

      <h2>Hari ini</h2>
      <div className="card">
        {todayList.length === 0 ? (
          <p className="muted">Tidak ada reminder aktif untuk hari ini.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Jam</th>
                <th>ID</th>
                <th>Judul</th>
              </tr>
            </thead>
            <tbody>
              {todayList.map((r) => (
                <tr key={r.id}>
                  <td>{r.time}</td>
                  <td>{r.id}</td>
                  <td>{r.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Besok</h2>
      <div className="card">
        {tomorrowList.length === 0 ? (
          <p className="muted">Tidak ada reminder aktif untuk hari kalender berikutnya.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Jam</th>
                <th>ID</th>
                <th>Judul</th>
              </tr>
            </thead>
            <tbody>
              {tomorrowList.map((r) => (
                <tr key={r.id}>
                  <td>{r.time}</td>
                  <td>{r.id}</td>
                  <td>{r.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
