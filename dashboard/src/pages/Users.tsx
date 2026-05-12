import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { Plus } from 'lucide-react';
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
  const [sheetOpen, setSheetOpen] = useState(false);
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
      setSheetOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="Pengguna"
        description="Kelola data pengguna"
        action={
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah User
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full sm:max-w-md">
              <SheetHeader>
                <SheetTitle>Tambah user baru</SheetTitle>
              </SheetHeader>
              <form className="mt-4 space-y-3" onSubmit={(e) => void onCreate(e)}>
                {error && sheetOpen ? <p className="text-sm text-destructive">{error}</p> : null}
                <div className="space-y-2">
                  <Label>Nomor (tanpa +)</Label>
                  <Input type="tel" inputMode="numeric" value={newPhone} onChange={(ev) => setNewPhone(ev.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label>Nama</Label>
                  <Input value={newName} onChange={(ev) => setNewName(ev.target.value)} required />
                </div>
                <Button type="submit" disabled={busy}>
                  Simpan
                </Button>
              </form>
            </SheetContent>
          </Sheet>
        }
      />

      <form
        className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]"
        onSubmit={(e) => { e.preventDefault(); setSkip(0); }}
      >
        <div className="space-y-2">
          <Label htmlFor="users-search">Cari nama / nomor</Label>
          <Input id="users-search" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Opsional" />
        </div>
        <div className="flex items-end">
          <Button type="submit" disabled={busy}>
            Cari
          </Button>
        </div>
      </form>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" disabled={busy || skip < take} onClick={() => setSkip((s) => Math.max(0, s - take))}>
          ← Sebelumnya
        </Button>
        <Button type="button" variant="outline" disabled={busy || users.length < take} onClick={() => setSkip((s) => s + take)}>
          Berikutnya →
        </Button>
        <span className="text-sm text-muted-foreground">
          {users.length > 0
            ? `Menampilkan ${skip + 1}–${skip + users.length}`
            : 'Tidak ada data'}
        </span>
      </div>
      {error && !sheetOpen ? <p className="text-sm text-destructive">{error}</p> : null}

      <Card>
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && users.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nomor</TableHead>
                  <TableHead>Nama</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Aktif</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.phone}>
                    <TableCell>{u.phone}</TableCell>
                    <TableCell>{u.name}</TableCell>
                    <TableCell>{u.role}</TableCell>
                    <TableCell>
                      <StatusBadge status={u.is_active ? 'approved' : 'rejected'}>{u.is_active ? 'Ya' : 'Tidak'}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      <Button type="button" variant="outline" size="sm" onClick={() => setEdit(u)}>
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </BpsDataStatePanel>
        </CardContent>
      </Card>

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
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit {user.phone}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {err ? <p className="text-sm text-destructive">{err}</p> : null}
          <div className="space-y-2">
            <Label>Nama</Label>
            <Input value={name} onChange={(ev) => setName(ev.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="user">user</SelectItem>
                <SelectItem value="admin">admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Status:</span>
            <Button
              type="button"
              variant={isActive ? 'outline' : 'default'}
              size="sm"
              onClick={() => setIsActive((prev) => !prev)}
            >
              {isActive ? 'Nonaktifkan' : 'Aktifkan'}
            </Button>
            <span className="text-sm">
              {isActive ? '(sekarang: Aktif)' : '(sekarang: Nonaktif)'}
            </span>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2">
              <Label>Jam reminder pagi</Label>
              <Input value={reminderPagi} onChange={(ev) => setReminderPagi(ev.target.value)} placeholder="07:25" />
            </div>
            <div className="space-y-2">
              <Label>Jam reminder sore</Label>
              <Input value={reminderSore} onChange={(ev) => setReminderSore(ev.target.value)} placeholder="16:05" />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Max follow-up</Label>
            <Input
              type="number"
              min={0}
              value={maxFollowups}
              onChange={(ev) => setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)}
            />
          </div>
          <div className="space-y-2">
            <Label>Hari kerja</Label>
            <div className="flex flex-wrap gap-2">
              {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant={dayBits.includes(d) ? 'default' : 'outline'}
                  onClick={() => toggleDay(d)}
                >
                  {DAY_LABELS[d]}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <Button type="button" disabled={busy} onClick={() => void save()}>
              Simpan
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Batal
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
