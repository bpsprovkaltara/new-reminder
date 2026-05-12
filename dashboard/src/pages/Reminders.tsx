import { type FormEvent, useCallback, useEffect, useState } from 'react';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '@bpsprovkaltara/design-system';
import { Plus, RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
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
  const [sheetOpen, setSheetOpen] = useState(false);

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
      setSheetOpen(false);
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
                    <Select value={newTarget} onValueChange={(v) => setNewTarget(v as 'all_active' | 'custom')}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all_active">Semua user aktif</SelectItem>
                        <SelectItem value="custom">Kustom (peserta)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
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
                  <Textarea rows={3} value={newTemplate} onChange={(ev) => setNewTemplate(ev.target.value)} required />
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

      <Card>
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && rows.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ID</TableHead>
                  <TableHead>Judul</TableHead>
                  <TableHead>Jam</TableHead>
                  <TableHead>Hari</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Button type="button" variant="link" className="h-auto p-0" onClick={() => onOpenReminder(r.id)}>
                        {r.id}
                      </Button>
                    </TableCell>
                    <TableCell>{r.title}</TableCell>
                    <TableCell>{r.time}</TableCell>
                    <TableCell className="text-muted-foreground">{parseDaysJson(r.days).map((d) => DAY_LABELS[d]).join(', ')}</TableCell>
                    <TableCell>
                      {r.target}
                      {r.target === 'custom' && r.participantCount != null ? ` (${r.participantCount})` : ''}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.isActive ? 'approved' : 'rejected'}>{r.isActive ? 'Aktif' : 'Off'}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      <Button type="button" variant="outline" size="sm" onClick={() => onOpenReminder(r.id)}>
                        Detail
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </BpsDataStatePanel>
        </CardContent>
      </Card>
    </div>
  );
}
