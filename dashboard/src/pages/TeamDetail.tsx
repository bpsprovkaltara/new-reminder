import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BpsFormSection,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Label,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from '@bpsprovkaltara/design-system';
import { ChevronLeft, RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api } from '../api';

type TeamInfo = { id: string; name: string; member_count?: number };
type MemberRow = { phone: string; name: string };
type UserRow = { phone: string; name: string; is_active: boolean };

export function TeamDetailPage({ id, goList }: { id: string; goList: () => void }) {
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [allUsers, setAllUsers] = useState<UserRow[]>([]);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast: showToast } = useToast();

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ team: TeamInfo; members: MemberRow[] }>(`/api/v1/teams/${encodeURIComponent(id)}`);
      setTeam(res.team);
      setMembers(res.members ?? []);
      setName(res.team.name);
      setSelected(new Set((res.members ?? []).map((m) => m.phone)));
    } catch (e) {
      setTeam(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const qs = new URLSearchParams({ take: '500', skip: '0' });
        const res = await api<{ users: UserRow[] }>(`/api/v1/users?${qs}`);
        setAllUsers(res.users.filter((u) => u.is_active));
      } catch {
        setAllUsers([]);
      }
    })();
  }, []);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allUsers;
    return allUsers.filter(
      (u) => u.phone.toLowerCase().includes(q) || u.name.toLowerCase().includes(q),
    );
  }, [allUsers, search]);

  function toggle(phone: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(phone)) next.delete(phone);
      else next.add(phone);
      return next;
    });
  }

  async function onRename(e: FormEvent) {
    e.preventDefault();
    if (!team) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/teams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      showToast({ title: 'Nama tim diperbarui.' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveMembers() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/teams/${encodeURIComponent(id)}/members`, {
        method: 'PUT',
        body: JSON.stringify({ phones: Array.from(selected) }),
      });
      showToast({ title: 'Anggota tersimpan.' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (error && !team) return <p className="text-sm text-destructive">{error}</p>;
  if (!team) return <p className="text-sm text-muted-foreground">{busy ? 'Memuat…' : '—'}</p>;

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title={`Tim: ${team.name}`}
        description={`ID: ${team.id} · ${members.length} anggota`}
        action={
          <Button type="button" variant="ghost" size="sm" onClick={() => void load()} disabled={busy}>
            <RefreshCcw className={cn('h-4 w-4', busy && 'animate-spin')} />
          </Button>
        }
      />

      <Button type="button" variant="outline" size="sm" onClick={goList}>
        <ChevronLeft className="mr-1 h-4 w-4" />
        Daftar tim
      </Button>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <BpsFormSection title="Anggota" description="Centang user untuk masuk tim. Klik Simpan untuk menerapkan perubahan.">
          <div className="space-y-3">
            <Input
              placeholder="Cari nama atau nomor…"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
            />
            <div className="rounded-md border">
              <div className="max-h-[420px] overflow-y-auto">
                {filteredUsers.length === 0 ? (
                  <div className="p-6">
                    <EmptyState title="Tidak ada user." />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="dt-header w-12" />
                        <TableHead className="dt-header">Nomor</TableHead>
                        <TableHead className="dt-header">Nama</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredUsers.map((u) => (
                        <TableRow key={u.phone} className="dt-row">
                          <TableCell className="dt-cell--dense">
                            <input
                              type="checkbox"
                              checked={selected.has(u.phone)}
                              onChange={() => toggle(u.phone)}
                              aria-label={`Pilih ${u.name}`}
                            />
                          </TableCell>
                          <TableCell className="dt-cell--dense font-mono text-xs">{u.phone}</TableCell>
                          <TableCell className="dt-cell--dense">{u.name}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">{selected.size} dipilih</p>
              <Button type="button" disabled={busy} onClick={() => void onSaveMembers()}>
                Simpan anggota
              </Button>
            </div>
          </div>
        </BpsFormSection>

        <div className="space-y-4">
          <BpsFormSection title="Pengaturan tim">
            <form className="space-y-3" onSubmit={(e) => void onRename(e)}>
              <div className="space-y-2">
                <Label>Nama tim</Label>
                <Input value={name} onChange={(ev) => setName(ev.target.value)} required />
              </div>
              <Button type="submit" disabled={busy} variant="outline">Simpan nama</Button>
            </form>
          </BpsFormSection>

          <Card>
            <CardHeader>
              <CardTitle>Anggota saat ini</CardTitle>
            </CardHeader>
            <CardContent>
              {members.length === 0 ? (
                <EmptyState title="Belum ada anggota." />
              ) : (
                <ul className="space-y-1 text-sm">
                  {members.map((m) => (
                    <li key={m.phone} className="flex items-center justify-between">
                      <span>{m.name || '(tanpa nama)'}</span>
                      <span className="font-mono text-xs text-muted-foreground">{m.phone}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
