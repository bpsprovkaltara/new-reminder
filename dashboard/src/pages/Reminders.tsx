import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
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
  Textarea,
} from '@bpsprovkaltara/design-system';
import { Plus, RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api, parseDaysJson } from '../api';
import { DataTable, type DataTableColumn } from '../components/data-table';
import { DataTablePager } from '../components/data-table-pager';
import { RowActionDelete, RowActionDetail } from '../components/row-actions';

const PAGE_SIZE = 10;

export type ReminderRow = {
  id: string;
  title: string;
  time: string;
  days: string;
  messageTemplate: string;
  target: string;
  teamId?: string | null;
  maxFollowups: number;
  isActive: boolean;
  participantCount?: number;
};

type TeamOption = { id: string; name: string };

const DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function RemindersPage({ onOpenReminder }: { onOpenReminder: (id: string) => void }) {
  const [rows, setRows] = useState<ReminderRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [newId, setNewId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newTime, setNewTime] = useState('07:25');
  const [newTemplate, setNewTemplate] = useState(
    '🔔 *Reminder: {title}*\n─────────────────────\nHalo *{name}*, ini pengingat untukmu.\n\nBalas *1* jika sudah selesai ✅\n_Maks pengingat susulan: {maxpengingat}×_',
  );
  const [newTarget, setNewTarget] = useState<'all_active' | 'team' | 'custom'>('all_active');
  const [newTeamId, setNewTeamId] = useState<string>('');
  const [teams, setTeams] = useState<TeamOption[]>([]);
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

  useEffect(() => {
    void (async () => {
      try {
        const res = await api<{ teams: TeamOption[] }>('/api/v1/teams');
        setTeams(res.teams);
      } catch {
        setTeams([]);
      }
    })();
  }, []);

  function toggleDay(d: number) {
    setDayBits((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const createdId = newId.trim();
    if (newTarget === 'team' && !newTeamId) {
      setError('Pilih tim terlebih dahulu');
      return;
    }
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
          team_id: newTarget === 'team' ? newTeamId : null,
          max_followups: 1,
          is_active: true,
        }),
      });
      setNewId('');
      setNewTitle('');
      setSheetOpen(false);
      await load();
      onOpenReminder(createdId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(reminder: ReminderRow) {
    if (!window.confirm(`Hapus reminder "${reminder.title}"? Jadwal ini tidak akan berjalan lagi.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(reminder.id)}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(
    () => rows.filter((r) => {
      if (filter === 'active') return r.isActive;
      if (filter === 'inactive') return !r.isActive;
      return true;
    }),
    [rows, filter],
  );

  useEffect(() => {
    setPage(0);
  }, [filter, rows]);

  const usePager = filtered.length > PAGE_SIZE;
  const pageRows = usePager ? filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) : filtered;

  const columns: DataTableColumn<ReminderRow>[] = useMemo(
    () => [
      {
        key: 'id',
        header: 'ID',
        cell: (r) => (
          <Button type="button" variant="link" className="h-auto p-0" onClick={() => onOpenReminder(r.id)}>
            {r.id}
          </Button>
        ),
        className: 'font-mono text-xs',
      },
      { key: 'title', header: 'Judul', cell: (r) => r.title },
      { key: 'time', header: 'Jam', cell: (r) => r.time, className: 'whitespace-nowrap' },
      {
        key: 'days',
        header: 'Hari',
        cell: (r) => parseDaysJson(r.days).map((d) => DAY_LABELS[d]).join(', '),
        className: 'text-muted-foreground',
      },
      {
        key: 'target',
        header: 'Target',
        cell: (r) =>
          `${r.target}${r.target === 'custom' && r.participantCount != null ? ` (${r.participantCount})` : ''}`,
      },
      {
        key: 'status',
        header: 'Status',
        cell: (r) => (
          <StatusBadge status={r.isActive ? 'approved' : 'rejected'}>
            {r.isActive ? 'Aktif' : 'Off'}
          </StatusBadge>
        ),
      },
    ],
    [onOpenReminder],
  );

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="Reminder"
        description="Kelola definisi reminder"
        action={
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Buat Reminder
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
              <SheetHeader>
                <SheetTitle>Buat reminder baru</SheetTitle>
              </SheetHeader>
              <form className="mt-4 space-y-4" onSubmit={(e) => void onCreate(e)}>
                {error ? <p className="text-sm text-destructive">{error}</p> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>ID (unik, tanpa spasi)</Label>
                    <Input value={newId} onChange={(ev) => setNewId(ev.target.value)} required placeholder="contoh_custom" />
                  </div>
                  <div className="space-y-2">
                    <Label>Judul</Label>
                    <Input value={newTitle} onChange={(ev) => setNewTitle(ev.target.value)} required />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Jam (HH:MM)</Label>
                    <Input value={newTime} onChange={(ev) => setNewTime(ev.target.value)} required pattern="\d{2}:\d{2}" />
                  </div>
                  <div className="space-y-2">
                    <Label>Target</Label>
                    <Select value={newTarget} onValueChange={(v) => setNewTarget(v as 'all_active' | 'team' | 'custom')}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all_active">Semua user aktif</SelectItem>
                        <SelectItem value="team">Tim kerja</SelectItem>
                        <SelectItem value="custom">Kustom (peserta)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {newTarget === 'team' ? (
                  <div className="space-y-2">
                    <Label>Tim kerja</Label>
                    <Select value={newTeamId} onValueChange={setNewTeamId}>
                      <SelectTrigger>
                        <SelectValue placeholder={teams.length === 0 ? 'Belum ada tim — buat di menu Tim Kerja' : 'Pilih tim'} />
                      </SelectTrigger>
                      <SelectContent>
                        {teams.map((t) => (
                          <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                <div className="space-y-2">
                  <Label>Hari (timezone Asia/Makassar)</Label>
                  <div className="flex flex-wrap gap-2">
                    {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                      <Button
                        key={d}
                        type="button"
                        variant={dayBits.includes(d) ? 'default' : 'outline'}
                        size="sm"
                        onClick={() => toggleDay(d)}
                      >
                        {DAY_LABELS[d]}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Template pesan</Label>
                  <Textarea rows={6} value={newTemplate} onChange={(ev) => setNewTemplate(ev.target.value)} required />
                  <p className="text-xs text-muted-foreground">
                    Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>, <code>{'{maxpengingat}'}</code>
                  </p>
                </div>
                <Button type="submit" disabled={busy || dayBits.length === 0}>
                  Simpan reminder
                </Button>
              </form>
            </SheetContent>
          </Sheet>
        }
      />

      <div className="grid gap-3 md:grid-cols-[200px_auto]">
        <div className="space-y-2">
          <Label>Filter status</Label>
          <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Semua</SelectItem>
              <SelectItem value="active">Aktif</SelectItem>
              <SelectItem value="inactive">Nonaktif</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-end">
          <Button type="button" variant="outline" onClick={() => void load()} disabled={busy}>
            <RefreshCcw className={cn('mr-2 h-4 w-4', busy && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>
      {error && !sheetOpen ? <p className="text-sm text-destructive">{error}</p> : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && rows.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<ReminderRow>
              columns={columns}
              rows={pageRows}
              loading={busy}
              getRowKey={(r) => r.id}
              rowActions={(r) => (
                <>
                  <RowActionDetail onClick={() => onOpenReminder(r.id)} />
                  <RowActionDelete onClick={() => void onDelete(r)} disabled={busy} label="Hapus reminder" />
                </>
              )}
              footer={
                usePager ? (
                  <DataTablePager
                    mode="offset"
                    busy={busy}
                    skip={page * PAGE_SIZE}
                    take={PAGE_SIZE}
                    currentCount={pageRows.length}
                    hasNextOverride={(page + 1) * PAGE_SIZE < filtered.length}
                    onPrev={() => setPage((p) => Math.max(0, p - 1))}
                    onNext={() => setPage((p) => p + 1)}
                  />
                ) : null
              }
            />
          </BpsDataStatePanel>
        </CardContent>
      </Card>
    </div>
  );
}
