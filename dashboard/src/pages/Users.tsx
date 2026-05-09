import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, parseDaysJson } from '../api';

export type UserRow = {
  phone: string;
  name: string;
  role: string;
  is_active: boolean;
  reminder_pagi?: string;
  reminder_sore?: string;
  hari_kerja?: string;
  max_followups?: number;
};

const DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [q, setQ] = useState('');
  const [skip, setSkip] = useState(0);
  const take = 50;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<UserRow | null>(null);
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ take: String(take), skip: String(skip) });
      if (q.trim()) qs.set('q', q.trim());
      const res = await api<{ users: UserRow[] }>(`/api/v1/users?${qs}`);
      setUsers(res.users);
    } catch (e) {
      setUsers([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [q, skip]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({ phone: newPhone.trim(), name: newName.trim(), role: 'user' }),
      });
      setNewPhone('');
      setNewName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1>Pengguna</h1>
      <div className="row">
        <div>
          <label>Cari nama / nomor</label>
          <input value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Opsional" />
        </div>
        <div style={{ flex: 0 }}>
          <label>&nbsp;</label>
          <button type="button" onClick={() => setSkip(0)}>
            Cari
          </button>
        </div>
      </div>
      <div style={{ marginBottom: 8 }}>
        <button type="button" disabled={busy || skip < take} onClick={() => setSkip((s) => Math.max(0, s - take))}>
          ← Prev
        </button>{' '}
        <button type="button" disabled={busy || users.length < take} onClick={() => setSkip((s) => s + take)}>
          Next →
        </button>
        <span className="muted" style={{ marginLeft: 8 }}>
          offset {skip}
        </span>
      </div>
      {error ? <p className="err">{error}</p> : null}

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Nomor</th>
              <th>Nama</th>
              <th>Role</th>
              <th>Aktif</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.phone}>
                <td>{u.phone}</td>
                <td>{u.name}</td>
                <td>{u.role}</td>
                <td>{u.is_active ? 'Ya' : 'Tidak'}</td>
                <td>
                  <button type="button" onClick={() => setEdit(u)}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Tambah user</h2>
      <form className="card" onSubmit={(e) => void onCreate(e)}>
        <div className="row">
          <div>
            <label>Nomor (tanpa +)</label>
            <input value={newPhone} onChange={(ev) => setNewPhone(ev.target.value)} required />
          </div>
          <div>
            <label>Nama</label>
            <input value={newName} onChange={(ev) => setNewName(ev.target.value)} required />
          </div>
        </div>
        <button type="submit" className="primary" disabled={busy}>
          Simpan
        </button>
      </form>

      {edit ? (
        <UserEditModal
          user={edit}
          onClose={() => setEdit(null)}
          onSaved={async () => {
            setEdit(null);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function UserEditModal({
  user,
  onClose,
  onSaved,
}: {
  user: UserRow;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(user.name);
  const [role, setRole] = useState(user.role);
  const [isActive, setIsActive] = useState(user.is_active);
  const [reminderPagi, setReminderPagi] = useState(user.reminder_pagi ?? '');
  const [reminderSore, setReminderSore] = useState(user.reminder_sore ?? '');
  const [maxFollowups, setMaxFollowups] = useState(user.max_followups ?? 1);
  const [dayBits, setDayBits] = useState(() => parseDaysJson(user.hari_kerja ?? '[]'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function toggleDay(d: number) {
    setDayBits((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  }

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/v1/users/${encodeURIComponent(user.phone)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          role,
          is_active: isActive,
          reminder_pagi: reminderPagi || undefined,
          reminder_sore: reminderSore || undefined,
          hari_kerja: dayBits,
          max_followups: maxFollowups,
        }),
      });
      await onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 50,
      }}
    >
      <div className="card" style={{ maxWidth: 480, width: '100%', maxHeight: '90vh', overflow: 'auto' }}>
        <h2 style={{ marginTop: 0 }}>Edit {user.phone}</h2>
        {err ? <p className="err">{err}</p> : null}
        <label>Nama</label>
        <input value={name} onChange={(ev) => setName(ev.target.value)} />
        <label style={{ marginTop: 8 }}>Role</label>
        <select value={role} onChange={(ev) => setRole(ev.target.value)}>
          <option value="user">user</option>
          <option value="admin">admin</option>
        </select>
        <label style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={isActive} onChange={(ev) => setIsActive(ev.target.checked)} />
          Aktif
        </label>
        <label style={{ marginTop: 8 }}>Jam reminder pagi</label>
        <input value={reminderPagi} onChange={(ev) => setReminderPagi(ev.target.value)} placeholder="07:25" />
        <label style={{ marginTop: 8 }}>Jam reminder sore</label>
        <input value={reminderSore} onChange={(ev) => setReminderSore(ev.target.value)} placeholder="16:05" />
        <label style={{ marginTop: 8 }}>Max follow-up</label>
        <input
          type="number"
          min={0}
          value={maxFollowups}
          onChange={(ev) => setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)}
        />
        <div style={{ marginTop: 8 }}>
          <label>Hari kerja</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <label key={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={dayBits.includes(d)} onChange={() => toggleDay(d)} />
                {DAY_LABELS[d]}
              </label>
            ))}
          </div>
        </div>
        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
            Simpan
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            Batal
          </button>
        </div>
      </div>
    </div>
  );
}
