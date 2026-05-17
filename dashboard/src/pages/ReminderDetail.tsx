import { type FormEvent, useCallback, useEffect, useState } from 'react';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast,
} from '@bpsprovkaltara/design-system';
import { ChevronLeft, RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api, parseDaysJson, previewTemplate } from '../api';
import { DataTable, type DataTableColumn } from '../components/data-table';
import { RowActionDelete } from '../components/row-actions';
import { WhatsAppMessagePreview } from '../components/WhatsAppMessagePreview';

type ReminderDetail = {
  id: string;
  title: string;
  time: string;
  days: string;
  messageTemplate: string;
  target: string;
  teamId?: string | null;
  maxFollowups: number;
  isActive: boolean;
};

type TeamOption = { id: string; name: string };

const DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

const PARTICIPANT_COLUMNS: DataTableColumn<string>[] = [
  { key: 'phone', header: 'Nomor', cell: (p) => p, className: 'font-mono text-xs' },
];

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
  const [target, setTarget] = useState<'all_active' | 'team' | 'custom'>('all_active');
  const [teamId, setTeamId] = useState<string>('');
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [teamInfo, setTeamInfo] = useState<TeamOption | null>(null);
  const [maxFollowups, setMaxFollowups] = useState(1);
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5]);
  const [phonesToAdd, setPhonesToAdd] = useState('');
  const [previewName, setPreviewName] = useState('Budi');
  const [testPhone, setTestPhone] = useState('');
  const { toast: showToast } = useToast();

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ reminder: ReminderDetail; participants: string[]; team: TeamOption | null }>(
        `/api/v1/reminders/${encodeURIComponent(id)}`,
      );
      const r = res.reminder;
      setReminder(r);
      setParticipants(res.participants ?? []);
      setTitle(r.title);
      setTime(r.time);
      setMessageTemplate(r.messageTemplate);
      const t: 'all_active' | 'team' | 'custom' =
        r.target === 'team' ? 'team' : r.target === 'custom' ? 'custom' : 'all_active';
      setTarget(t);
      setTeamId(r.teamId ?? '');
      setTeamInfo(res.team ?? null);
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

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!reminder) return;
    if (target === 'team' && !teamId) {
      setError('Pilih tim terlebih dahulu');
      return;
    }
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
          team_id: target === 'team' ? teamId : null,
          max_followups: maxFollowups,
        }),
      });
      showToast({ title: 'Perubahan disimpan.' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function setActive(isActive: boolean) {
    const label = isActive ? 'Aktifkan' : 'Nonaktifkan';
    if (!window.confirm(`${label} reminder ini?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      });
      showToast({ title: isActive ? 'Diaktifkan.' : 'Dinonaktifkan.' });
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
      showToast({ title: `${phones.length} nomor ditambahkan (jika valid).` });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeParticipant(phone: string) {
    if (!window.confirm(`Hapus peserta ${phone}?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}/participants/${encodeURIComponent(phone)}`, {
        method: 'DELETE',
      });
      showToast({ title: 'Peserta dihapus.' });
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
      showToast({ title: 'Tes diantrekan.', description: `deliveryId: ${res.deliveryId ?? '—'}` });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteReminder() {
    if (!reminder) return;
    if (!window.confirm(`Hapus reminder "${reminder.title}"? Jadwal ini tidak akan berjalan lagi.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/reminders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast({ title: 'Reminder dihapus.' });
      goList();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  if (error && !reminder) return <p className="text-sm text-destructive">{error}</p>;
  if (!reminder) return <p className="text-sm text-muted-foreground">{busy ? 'Memuat…' : '—'}</p>;

  const customEmpty = reminder.target === 'custom' && participants.length === 0;

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title={`Reminder: ${reminder.id}`}
        action={
          <div className="flex items-center gap-2">
            {reminder.isActive ? (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void setActive(false)}>
                Nonaktifkan
              </Button>
            ) : (
              <Button type="button" size="sm" disabled={busy} onClick={() => void setActive(true)}>
                Aktifkan
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => void load()} disabled={busy}>
              <RefreshCcw className={cn('h-4 w-4', busy && 'animate-spin')} />
            </Button>
            <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void deleteReminder()}>
              Hapus
            </Button>
          </div>
        }
      />

      <Button type="button" variant="outline" size="sm" onClick={goList}>
        <ChevronLeft className="mr-1 h-4 w-4" />
        Daftar reminder
      </Button>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {customEmpty ? <p className="text-sm text-destructive">Peringatan: target kustom tanpa peserta.</p> : null}

      <div className="flex items-center gap-3">
        <span className="text-sm">Status:</span>
        <StatusBadge status={reminder.isActive ? 'approved' : 'rejected'}>
          {reminder.isActive ? 'Aktif' : 'Nonaktif'}
        </StatusBadge>
      </div>

      <Tabs defaultValue="konfigurasi">
        <TabsList>
          <TabsTrigger value="konfigurasi">Konfigurasi</TabsTrigger>
          <TabsTrigger value="peserta">
            Peserta{reminder.target === 'custom' ? ` (${participants.length})` : ''}
          </TabsTrigger>
          <TabsTrigger value="tes">Tes & Diagnostik</TabsTrigger>
        </TabsList>

        {/* Tab Konfigurasi */}
        <TabsContent value="konfigurasi" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
            <BpsFormSection title="Konfigurasi" description="Atur jadwal, target, dan template pesan">
              <form className="space-y-4" onSubmit={(e) => void onSave(e)}>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label>Judul</Label>
                      <Input value={title} onChange={(ev) => setTitle(ev.target.value)} required />
                    </div>
                    <div className="space-y-2">
                      <Label>Jam (HH:MM)</Label>
                      <Input value={time} onChange={(ev) => setTime(ev.target.value)} required />
                    </div>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label>Target</Label>
                      <Select value={target} onValueChange={(v) => setTarget(v as 'all_active' | 'team' | 'custom')}>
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
                    <div className="space-y-2">
                      <Label>Max follow-up</Label>
                      <Input
                        type="number"
                        min={0}
                        value={maxFollowups}
                        onChange={(ev) => setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)}
                      />
                    </div>
                  </div>
                  {target === 'team' ? (
                    <div className="space-y-2">
                      <Label>Tim kerja</Label>
                      <Select value={teamId} onValueChange={setTeamId}>
                        <SelectTrigger>
                          <SelectValue placeholder={teams.length === 0 ? 'Belum ada tim' : 'Pilih tim'} />
                        </SelectTrigger>
                        <SelectContent>
                          {teams.map((t) => (
                            <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {teamInfo ? (
                        <p className="text-xs text-muted-foreground">Tim aktif: {teamInfo.name}</p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="space-y-2">
                    <Label>Hari (Asia/Makassar)</Label>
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
                  <div className="space-y-2">
                    <Label>Template pesan</Label>
                    <Textarea rows={4} value={messageTemplate} onChange={(ev) => setMessageTemplate(ev.target.value)} required />
                    <p className="text-xs text-muted-foreground">
                      Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>, <code>{'{maxpengingat}'}</code>
                    </p>
                  </div>
                  <Button type="submit" disabled={busy || dayBits.length === 0}>
                    Simpan perubahan
                  </Button>
                </form>
            </BpsFormSection>

            <BpsFormSection title="Preview pesan" description="Tampilan pesan dengan nama contoh">
              <Label>Nama contoh</Label>
              <Input value={previewName} onChange={(ev) => setPreviewName(ev.target.value)} />
              <WhatsAppMessagePreview
                text={previewTemplate(messageTemplate, {
                  name: previewName,
                  title,
                  maxFollowups,
                })}
              />
            </BpsFormSection>
          </div>
        </TabsContent>

        {/* Tab Peserta */}
        <TabsContent value="peserta" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Peserta (target kustom)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {reminder.target !== 'custom' ? (
                <p className="text-sm text-muted-foreground">Ubah target ke &quot;Kustom&quot; lalu simpan.</p>
              ) : (
                <>
                  <DataTable<string>
                    dense
                    columns={PARTICIPANT_COLUMNS}
                    rows={participants}
                    getRowKey={(p) => p}
                    empty={<EmptyState title="Belum ada peserta." />}
                    rowActions={(p) => (
                      <RowActionDelete onClick={() => void removeParticipant(p)} disabled={busy} label="Hapus peserta" />
                    )}
                  />
                  <Separator />
                  <div className="space-y-2">
                    <Label>Tambah nomor (pisahkan koma/spasi)</Label>
                    <Textarea rows={2} value={phonesToAdd} onChange={(ev) => setPhonesToAdd(ev.target.value)} />
                  </div>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void addParticipants()}>
                    Tambah peserta
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab Tes & Diagnostik */}
        <TabsContent value="tes" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Kirim tes</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">Nomor harus sudah terdaftar sebagai user.</p>
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
                <div className="space-y-2">
                  <Label>Nomor WhatsApp</Label>
                  <Input type="tel" inputMode="numeric" value={testPhone} onChange={(ev) => setTestPhone(ev.target.value)} placeholder="62812…" />
                </div>
                <div className="flex items-end">
                  <Button type="button" disabled={busy} onClick={() => void sendTest()}>
                    Kirim tes
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
