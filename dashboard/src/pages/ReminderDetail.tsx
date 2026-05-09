import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, parseDaysJson, previewTemplate } from '../api';

type ReminderDetail = {
  id: string;
  title: string;
  time: string;
  days: string;
  messageTemplate: string;
  target: string;
  maxFollowups: number;
  isActive: boolean;
};

const DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function ReminderDetailPage({
  id,
  goList,
}: {
  id: string;
  goList: () => void;
}) {
  const [reminder, setReminder] = useState<ReminderDetail | null>(null);
  const [participants, setParticipants] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [time, setTime] = useState('');
  const [messageTemplate, setMessageTemplate] = useState('');
  const [target, setTarget] = useState<'all_active' | 'custom'>('all_active');
  const [maxFollowups, setMaxFollowups] = useState(1);
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5]);
  const [phonesToAdd, setPhonesToAdd] = useState('');
  const [previewName, setPreviewName] = useState('Budi');
  const [testPhone, setTestPhone] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    setToast(null);
    try {
      const res = await api<{ reminder: ReminderDetail; participants: string[] }>(
        `/api/v1/reminders/${encodeURIComponent(id)}`,
      );
      const r = res.reminder;
      setReminder(r);
      setParticipants(res.participants ?? []);
      setTitle(r.title);
      setTime(r.time);
      setMessageTemplate(r.messageTemplate);
      setTarget(r.target === 'custom' ? 'custom' : 'all_active');
      setMaxFollowups(r.maxFollowups);
      setDayBits(parseDaysJson(r.days));
    } catch (e) {
      setReminder(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggleDay(d: number) {
    setDayBits((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!reminder) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title,
          time,
          days: dayBits,
          message_template: messageTemplate,
          target,
          max_followups: maxFollowups,
        }),
      });
      setToast('Perubahan disimpan.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function setActive(isActive: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      });
      setToast(isActive ? 'Diaktifkan.' : 'Dinonaktifkan.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function addParticipants() {
    const phones = phonesToAdd
      .split(/[\s,;]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (!phones.length) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}/participants`, {
        method: 'POST',
        body: JSON.stringify({ phones }),
      });
      setPhonesToAdd('');
      setToast(`${phones.length} nomor ditambahkan (jika valid).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeParticipant(phone: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}/participants/${encodeURIComponent(phone)}`, {
        method: 'DELETE',
      });
      setToast('Peserta dihapus.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    const phone = testPhone.trim();
    if (!phone) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ deliveryId?: string }>(`/api/v1/reminders/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
      setToast(`Tes diantrekan. deliveryId: ${res.deliveryId ?? '—'}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (error && !reminder) return <p className="err">{error}</p>;
  if (!reminder) return <p className="muted">{busy ? 'Memuat…' : '—'}</p>;

  const customEmpty = reminder.target === 'custom' && participants.length === 0;

  return (
    <div>
      <p>
        <button type="button" onClick={goList}>
          ← Daftar reminder
        </button>
      </p>
      <h1>Reminder: {reminder.id}</h1>
      {toast ? <p className="muted">{toast}</p> : null}
      {error ? <p className="err">{error}</p> : null}

      {customEmpty ? (
        <div className="card err">Peringatan: target kustom tanpa peserta — scheduler tidak akan mengirim.</div>
      ) : null}

      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span>Status: {reminder.isActive ? 'Aktif' : 'Nonaktif'}</span>
        {reminder.isActive ? (
          <button type="button" disabled={busy} onClick={() => void setActive(false)}>
            Nonaktifkan
          </button>
        ) : (
          <button type="button" className="primary" disabled={busy} onClick={() => void setActive(true)}>
            Aktifkan
          </button>
        )}
      </div>

      <h2>Konfigurasi</h2>
      <form className="card" onSubmit={(e) => void onSave(e)}>
        <div className="row">
          <div>
            <label>Judul</label>
            <input value={title} onChange={(ev) => setTitle(ev.target.value)} required />
          </div>
          <div>
            <label>Jam (HH:MM)</label>
            <input value={time} onChange={(ev) => setTime(ev.target.value)} required />
          </div>
        </div>
        <div className="row">
          <div>
            <label>Target</label>
            <select value={target} onChange={(ev) => setTarget(ev.target.value as 'all_active' | 'custom')}>
              <option value="all_active">Semua user aktif</option>
              <option value="custom">Kustom (peserta)</option>
            </select>
          </div>
          <div>
            <label>Max follow-up</label>
            <input
              type="number"
              min={0}
              value={maxFollowups}
              onChange={(ev) => setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)}
            />
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label>Hari (0=Min … 6=Sab, Asia/Makassar)</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <label key={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={dayBits.includes(d)} onChange={() => toggleDay(d)} />
                {DAY_LABELS[d]}
              </label>
            ))}
          </div>
        </div>
        <label>Template pesan</label>
        <textarea rows={4} value={messageTemplate} onChange={(ev) => setMessageTemplate(ev.target.value)} required />
        <div style={{ marginTop: 12 }}>
          <button type="submit" className="primary" disabled={busy || dayBits.length === 0}>
            Simpan perubahan
          </button>
        </div>
      </form>

      <h2>Preview pesan</h2>
      <div className="card">
        <label>Nama contoh</label>
        <input value={previewName} onChange={(ev) => setPreviewName(ev.target.value)} />
        <pre style={{ marginTop: 12, whiteSpace: 'pre-wrap' }}>{previewTemplate(messageTemplate, previewName)}</pre>
      </div>

      <h2>Peserta (target kustom)</h2>
      <div className="card">
        {reminder.target !== 'custom' ? (
          <p className="muted">Ubah target ke &quot;Kustom&quot; lalu simpan untuk mengelola peserta.</p>
        ) : (
          <>
            <table>
              <tbody>
                {participants.map((p) => (
                  <tr key={p}>
                    <td>{p}</td>
                    <td>
                      <button type="button" disabled={busy} onClick={() => void removeParticipant(p)}>
                        Hapus
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <label style={{ marginTop: 12 }}>Tambah nomor (pisahkan koma/spasi)</label>
            <textarea rows={2} value={phonesToAdd} onChange={(ev) => setPhonesToAdd(ev.target.value)} />
            <div style={{ marginTop: 8 }}>
              <button type="button" disabled={busy} onClick={() => void addParticipants()}>
                Tambah peserta
              </button>
            </div>
          </>
        )}
      </div>

      <h2>Kirim tes</h2>
      <div className="card">
        <p className="muted">Nomor harus sudah terdaftar sebagai user.</p>
        <div className="row">
          <div>
            <label>Nomor WhatsApp</label>
            <input value={testPhone} onChange={(ev) => setTestPhone(ev.target.value)} placeholder="62812…" />
          </div>
          <div style={{ flex: 0 }}>
            <label>&nbsp;</label>
            <button type="button" className="primary" disabled={busy} onClick={() => void sendTest()}>
              Kirim tes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
