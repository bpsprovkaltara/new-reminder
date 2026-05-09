import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';

type DeliveryItem = {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  kind: string;
  followupSeq: number | null;
  slotTime: string;
  status: string;
  sentAt: string | null;
  createdAt: string;
};

export function DeliveriesPage({ reminderIds }: { reminderIds: string[] }) {
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('');
  const [reminderId, setReminderId] = useState('');
  const [phone, setPhone] = useState('');
  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filters = useRef({ date, status, reminderId, phone });
  filters.current = { date, status, reminderId, phone };

  const fetchPage = useCallback(async (cursor: string | null, append: boolean) => {
    const f = filters.current;
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ take: '50' });
      if (f.date) qs.set('date', f.date);
      if (f.status) qs.set('status', f.status);
      if (f.reminderId) qs.set('reminderId', f.reminderId);
      if (f.phone.trim()) qs.set('phone', f.phone.trim());
      if (cursor) qs.set('cursor', cursor);
      const res = await api<{ items: DeliveryItem[]; nextCursor: string | null }>(`/api/v1/deliveries?${qs}`);
      setItems((prev) => (append ? [...prev, ...res.items] : res.items));
      setNextCursor(res.nextCursor);
    } catch (e) {
      if (!append) setItems([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void fetchPage(null, false);
  }, [date, status, reminderId, fetchPage]);

  return (
    <div>
      <h1>Riwayat pengiriman</h1>
      <div className="card">
        <div className="row">
          <div>
            <label>Tanggal (YYYY-MM-DD)</label>
            <input value={date} onChange={(ev) => setDate(ev.target.value)} placeholder="2026-05-02" />
          </div>
          <div>
            <label>Status</label>
            <select value={status} onChange={(ev) => setStatus(ev.target.value)}>
              <option value="">Semua</option>
              <option value="QUEUED">QUEUED</option>
              <option value="SENT">SENT</option>
              <option value="FAILED">FAILED</option>
              <option value="SKIPPED">SKIPPED</option>
              <option value="EXPIRED">EXPIRED</option>
            </select>
          </div>
          <div>
            <label>Reminder</label>
            <select value={reminderId} onChange={(ev) => setReminderId(ev.target.value)}>
              <option value="">Semua</option>
              {reminderIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row">
          <div>
            <label>Nomor</label>
            <input value={phone} onChange={(ev) => setPhone(ev.target.value)} />
          </div>
          <div style={{ flex: 0 }}>
            <label>&nbsp;</label>
            <button type="button" onClick={() => void fetchPage(null, false)}>
              Terapkan
            </button>
          </div>
        </div>
      </div>
      {error ? <p className="err">{error}</p> : null}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Tanggal</th>
              <th>Status</th>
              <th>Nomor</th>
              <th>Reminder</th>
              <th>Slot</th>
              <th>Dibuat</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td>{it.date}</td>
                <td>{it.status}</td>
                <td>{it.phone}</td>
                <td>{it.reminderId}</td>
                <td>{it.slotTime}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{new Date(it.createdAt).toLocaleString('id-ID')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {nextCursor ? (
          <button type="button" style={{ marginTop: 8 }} disabled={busy} onClick={() => void fetchPage(nextCursor, true)}>
            Muat lebih banyak
          </button>
        ) : null}
      </div>
    </div>
  );
}
