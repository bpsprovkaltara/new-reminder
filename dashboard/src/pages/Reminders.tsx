import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, parseDaysJson } from '../api';

export type ReminderRow = {
  id: string;
  title: string;
  time: string;
  days: string;
  messageTemplate: string;
  target: string;
  maxFollowups: number;
  isActive: boolean;
  participantCount?: number;
};

const DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function RemindersPage({ onOpenReminder }: { onOpenReminder: (id: string) => void }) {
  const [rows, setRows] = useState<ReminderRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newId, setNewId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newTime, setNewTime] = useState('07:25');
  const [newTemplate, setNewTemplate] = useState('Halo {name}, ini pengingat.');
  const [newTarget, setNewTarget] = useState<'all_active' | 'custom'>('all_active');
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5]);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ reminders: ReminderRow[] }>('/api/v1/reminders');
      setRows(res.reminders);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function toggleDay(d: number) {
    setDayBits((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const createdId = newId.trim();
    setBusy(true);
    setError(null);
    try {
      await api('/api/v1/reminders', {
        method: 'POST',
        body: JSON.stringify({
          id: createdId,
          title: newTitle.trim(),
          time: newTime,
          days: dayBits,
          message_template: newTemplate,
          target: newTarget,
          max_followups: 1,
          is_active: true,
        }),
      });
      setNewId('');
      setNewTitle('');
      await load();
      onOpenReminder(createdId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const filtered = rows.filter((r) => {
    if (filter === 'active') return r.isActive;
    if (filter === 'inactive') return !r.isActive;
    return true;
  });

  return (
    <div>
      <h1>Reminder</h1>
      <div className="row">
        <div>
          <label>Filter status</label>
          <select value={filter} onChange={(ev) => setFilter(ev.target.value as typeof filter)}>
            <option value="all">Semua</option>
            <option value="active">Aktif</option>
            <option value="inactive">Nonaktif</option>
          </select>
        </div>
        <div style={{ flex: 0 }}>
          <label>&nbsp;</label>
          <button type="button" onClick={() => void load()} disabled={busy}>
            Refresh
          </button>
        </div>
      </div>
      {error ? <p className="err">{error}</p> : null}

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Judul</th>
              <th>Jam</th>
              <th>Hari</th>
              <th>Target</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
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
                <td className="muted">{parseDaysJson(r.days).map((d) => DAY_LABELS[d]).join(', ')}</td>
                <td>
                  {r.target}
                  {r.target === 'custom' && r.participantCount != null ? ` (${r.participantCount})` : ''}
                </td>
                <td>{r.isActive ? 'Aktif' : 'Off'}</td>
                <td>
                  <button type="button" onClick={() => onOpenReminder(r.id)}>
                    Detail
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Buat reminder baru</h2>
      <form className="card" onSubmit={(e) => void onCreate(e)}>
        <div className="row">
          <div>
            <label>ID (unik, tanpa spasi)</label>
            <input value={newId} onChange={(ev) => setNewId(ev.target.value)} required placeholder="contoh_custom" />
          </div>
          <div>
            <label>Judul</label>
            <input value={newTitle} onChange={(ev) => setNewTitle(ev.target.value)} required />
          </div>
        </div>
        <div className="row">
          <div>
            <label>Jam (HH:MM)</label>
            <input value={newTime} onChange={(ev) => setNewTime(ev.target.value)} required pattern="\d{2}:\d{2}" />
          </div>
          <div>
            <label>Target</label>
            <select value={newTarget} onChange={(ev) => setNewTarget(ev.target.value as 'all_active' | 'custom')}>
              <option value="all_active">Semua user aktif</option>
              <option value="custom">Kustom (peserta)</option>
            </select>
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label>Hari (timezone Asia/Makassar, 0=Min … 6=Sab)</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <label key={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={dayBits.includes(d)} onChange={() => toggleDay(d)} />
                {DAY_LABELS[d]}
              </label>
            ))}
          </div>
        </div>
        <label>Template pesan (gunakan {'{name}'})</label>
        <textarea rows={3} value={newTemplate} onChange={(ev) => setNewTemplate(ev.target.value)} required />
        <div style={{ marginTop: 12 }}>
          <button type="submit" className="primary" disabled={busy || dayBits.length === 0}>
            Simpan reminder
          </button>
        </div>
      </form>
    </div>
  );
}
