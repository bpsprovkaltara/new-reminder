import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { FormSection } from '@/components/ui/form-section'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { EmptyState } from '@/components/patterns/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { StatusBadge } from '@/components/ui/status-badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { ChevronLeft } from 'lucide-react'
import { parseDaysJson, previewTemplate } from '../api'
import { DayOfWeekPicker } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import { WhatsAppMessagePreview } from '../components/WhatsAppMessagePreview'
import { activeTone } from '../lib/status-tone'
import {
  useDeleteReminderDetail,
  useReminderDetail,
  useReminderParticipants,
  useRemoveReminderParticipant,
  useTeams,
  useTestReminder,
  useToggleReminderActive,
  useUpdateReminderDetail,
} from '../queries'

export const Route = createFileRoute('/_authenticated/reminder/$id')({
  staticData: {
    label: 'Detail Reminder',
    parentTo: '/reminders',
    parentLabel: 'Reminder',
  },
  component: ReminderDetailPage,
})

type ReminderDetail = {
  id: string
  title: string
  time: string
  days: string
  messageTemplate: string
  target: string
  teamId?: string | null
  maxFollowups: number
  isActive: boolean
}

type TeamOption = { id: string; name: string }

type ConfirmKind =
  | { kind: 'active'; isActive: boolean }
  | { kind: 'removeParticipant'; phone: string }
  | { kind: 'deleteReminder' }

const PARTICIPANT_COLUMNS: DataTableColumn<string>[] = [
  {
    key: 'phone',
    header: 'Nomor',
    cell: (p) => p,
    className: 'font-mono text-xs',
  },
]

export function ReminderDetailPage() {
  const { id } = Route.useParams()
  const navigate = useNavigate()
  const goList = () => void navigate({ to: '/reminders' })
  const [reminder, setReminder] = useState<ReminderDetail | null>(null)
  const [participants, setParticipants] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState('')
  const [time, setTime] = useState('')
  const [messageTemplate, setMessageTemplate] = useState('')
  const [target, setTarget] = useState<'all_active' | 'team' | 'custom'>(
    'all_active',
  )
  const [teamId, setTeamId] = useState<string>('')
  const [teams, setTeams] = useState<TeamOption[]>([])
  const [teamInfo, setTeamInfo] = useState<TeamOption | null>(null)
  const [maxFollowups, setMaxFollowups] = useState(1)
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])
  const [phonesToAdd, setPhonesToAdd] = useState('')
  const [previewName, setPreviewName] = useState('Budi')
  const [testPhone, setTestPhone] = useState('')
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const { toast: showToast } = useToast()
  const detailQuery = useReminderDetail<{
    reminder?: ReminderDetail
    participants?: string[]
    team?: TeamOption | null
  }>(id)
  const teamsQuery = useTeams()
  const updateReminder = useUpdateReminderDetail(id)
  const addParticipantMutation = useReminderParticipants(id)
  const removeParticipantMutation = useRemoveReminderParticipant(id)
  const testReminder = useTestReminder(id)
  const toggleActive = useToggleReminderActive(id)
  const deleteReminder = useDeleteReminderDetail(id)
  const queryBusy = detailQuery.isFetching || teamsQuery.isFetching

  useEffect(() => {
    const res = detailQuery.data
    if (!res) return
      const r = res.reminder
      if (!r) return
      setReminder(r)
      setParticipants(res.participants ?? [])
      setTitle(r.title)
      setTime(r.time)
      setMessageTemplate(r.messageTemplate)
      const t: 'all_active' | 'team' | 'custom' =
        r.target === 'team'
          ? 'team'
          : r.target === 'custom'
            ? 'custom'
            : 'all_active'
      setTarget(t)
      setTeamId(r.teamId ?? '')
      setTeamInfo(res.team ?? null)
      setMaxFollowups(r.maxFollowups)
      setDayBits(parseDaysJson(r.days))
  }, [detailQuery.data])

  useEffect(() => {
    setTeams(teamsQuery.data ?? [])
  }, [teamsQuery.data])

  async function onSave(e: FormEvent) {
    e.preventDefault()
    if (!reminder) return
    if (target === 'team' && !teamId) {
      setError('Pilih tim terlebih dahulu')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await updateReminder.mutateAsync({
          title,
          time,
          days: dayBits,
          messageTemplate,
          target,
          teamId: target === 'team' ? teamId : null,
          maxFollowups,
      })
      showToast({ title: 'Perubahan disimpan.' })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function addParticipants() {
    const phones = phonesToAdd
      .split(/[\s,;]+/)
      .map((p) => p.trim())
      .filter(Boolean)
    if (!phones.length) return
    setBusy(true)
    setError(null)
    try {
      await addParticipantMutation.mutateAsync(phones)
      setPhonesToAdd('')
      showToast({ title: `${phones.length} nomor ditambahkan (jika valid).` })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function sendTest() {
    const phone = testPhone.trim()
    if (!phone) return
    setBusy(true)
    setError(null)
    try {
      const res = await testReminder.mutateAsync(phone)
      showToast({
        title: 'Tes diantrekan.',
        description: `deliveryId: ${res.deliveryId ?? '—'}`,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function runConfirm() {
    if (!confirm) return
    setConfirmBusy(true)
    setError(null)
    try {
      if (confirm.kind === 'active') {
        await toggleActive.mutateAsync(confirm.isActive)
        showToast({
          title: confirm.isActive ? 'Diaktifkan.' : 'Dinonaktifkan.',
        })
        setConfirm(null)
      } else if (confirm.kind === 'removeParticipant') {
        await removeParticipantMutation.mutateAsync(confirm.phone)
        showToast({ title: 'Peserta dihapus.' })
        setConfirm(null)
      } else {
        const res = await deleteReminder.mutateAsync()
        showToast({
          title: res.softDeleted
            ? 'Reminder dinonaktifkan (punya riwayat pengiriman).'
            : 'Reminder dihapus.',
        })
        setConfirm(null)
        goList()
        return
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setConfirmBusy(false)
    }
  }

  const loadError = error ?? detailQuery.error?.message ?? null
  if (loadError && !reminder)
    return <p className="text-sm text-destructive">{loadError}</p>
  if (!reminder)
    return (
      <p className="text-sm text-muted-foreground">{busy ? 'Memuat…' : '—'}</p>
    )

  const customEmpty = reminder.target === 'custom' && participants.length === 0

  const confirmTitle =
    confirm?.kind === 'active'
      ? confirm.isActive
        ? 'Aktifkan reminder?'
        : 'Nonaktifkan reminder?'
      : confirm?.kind === 'removeParticipant'
        ? 'Hapus peserta?'
        : confirm?.kind === 'deleteReminder'
          ? 'Hapus reminder?'
          : ''

  const confirmDescription =
    confirm?.kind === 'active' ? (
      <>Reminder akan {confirm.isActive ? 'diaktifkan' : 'dinonaktifkan'}.</>
    ) : confirm?.kind === 'removeParticipant' ? (
      <>
        Peserta <strong className="font-mono">{confirm.phone}</strong> akan
        dihapus dari daftar.
      </>
    ) : confirm?.kind === 'deleteReminder' ? (
      <>
        Reminder <strong>{reminder.title}</strong> akan dihapus. Jadwal ini
        tidak akan berjalan lagi.
      </>
    ) : null

  const confirmLabel =
    confirm?.kind === 'active'
      ? confirm.isActive
        ? 'Aktifkan'
        : 'Nonaktifkan'
      : 'Hapus'

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Reminder: ${reminder.id}`}
        action={
          <div className="flex items-center gap-2">
            {reminder.isActive ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm({ kind: 'active', isActive: false })}
              >
                Nonaktifkan
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm({ kind: 'active', isActive: true })}
              >
                Aktifkan
              </Button>
            )}
            <RefreshButton
              onClick={() => void detailQuery.refetch()}
              busy={busy || queryBusy}
              iconOnly
            />
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => setConfirm({ kind: 'deleteReminder' })}
            >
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
      {customEmpty ? (
        <p className="text-sm text-destructive">
          Peringatan: target kustom tanpa peserta.
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <span className="text-sm">Status:</span>
        <StatusBadge variant={activeTone(reminder.isActive)}>
          {reminder.isActive ? 'Aktif' : 'Nonaktif'}
        </StatusBadge>
      </div>

      <Tabs defaultValue="konfigurasi">
        <TabsList>
          <TabsTrigger value="konfigurasi">Konfigurasi</TabsTrigger>
          <TabsTrigger value="peserta">
            Peserta
            {reminder.target === 'custom' ? ` (${participants.length})` : ''}
          </TabsTrigger>
          <TabsTrigger value="tes">Tes & Diagnostik</TabsTrigger>
        </TabsList>

        <TabsContent value="konfigurasi" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
            <FormSection
              title="Konfigurasi"
              description="Atur jadwal, target, dan template pesan"
            >
              <form className="space-y-4" onSubmit={(e) => void onSave(e)}>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Judul</Label>
                    <Input
                      value={title}
                      onChange={(ev) => setTitle(ev.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Jam (HH:MM)</Label>
                    <Input
                      value={time}
                      onChange={(ev) => setTime(ev.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Target</Label>
                    <Select
                      value={target}
                      onValueChange={(v) =>
                        setTarget(v as 'all_active' | 'team' | 'custom')
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all_active">
                          Semua user aktif
                        </SelectItem>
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
                      onChange={(ev) =>
                        setMaxFollowups(
                          Number.parseInt(ev.target.value, 10) || 0,
                        )
                      }
                    />
                  </div>
                </div>
                {target === 'team' ? (
                  <div className="space-y-2">
                    <Label>Tim kerja</Label>
                    <Select value={teamId} onValueChange={setTeamId}>
                      <SelectTrigger>
                        <SelectValue
                          placeholder={
                            teams.length === 0 ? 'Belum ada tim' : 'Pilih tim'
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {teams.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {teamInfo ? (
                      <p className="text-xs text-muted-foreground">
                        Tim aktif: {teamInfo.name}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="space-y-2">
                  <Label>Hari (Asia/Makassar)</Label>
                  <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
                </div>
                <div className="space-y-2">
                  <Label>Template pesan</Label>
                  <Textarea
                    rows={4}
                    value={messageTemplate}
                    onChange={(ev) => setMessageTemplate(ev.target.value)}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>,{' '}
                    <code>{'{maxpengingat}'}</code>
                  </p>
                </div>
                <Button type="submit" disabled={busy || dayBits.length === 0}>
                  Simpan perubahan
                </Button>
              </form>
            </FormSection>

            <FormSection
              title="Preview pesan"
              description="Tampilan pesan dengan nama contoh"
            >
              <Label>Nama contoh</Label>
              <Input
                value={previewName}
                onChange={(ev) => setPreviewName(ev.target.value)}
              />
              <WhatsAppMessagePreview
                text={previewTemplate(messageTemplate, {
                  name: previewName,
                  title,
                  maxFollowups,
                })}
              />
            </FormSection>
          </div>
        </TabsContent>

        <TabsContent value="peserta" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Peserta (target kustom)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {reminder.target !== 'custom' ? (
                <p className="text-sm text-muted-foreground">
                  Ubah target ke &quot;Kustom&quot; lalu simpan.
                </p>
              ) : (
                <>
                  <DataTable<string>
                    dense
                    columns={PARTICIPANT_COLUMNS}
                    rows={participants}
                    getRowKey={(p) => p}
                    empty={<EmptyState title="Belum ada data." />}
                    rowActions={(p) => (
                      <RowActionDelete
                        onClick={() =>
                          setConfirm({ kind: 'removeParticipant', phone: p })
                        }
                        disabled={busy}
                        label="Hapus peserta"
                      />
                    )}
                  />
                  <Separator />
                  <div className="space-y-2">
                    <Label>Tambah nomor (pisahkan koma/spasi)</Label>
                    <Textarea
                      rows={2}
                      value={phonesToAdd}
                      onChange={(ev) => setPhonesToAdd(ev.target.value)}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void addParticipants()}
                  >
                    Tambah peserta
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="tes" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Kirim tes</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Nomor harus sudah terdaftar sebagai user.
              </p>
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
                <div className="space-y-2">
                  <Label>Nomor WhatsApp</Label>
                  <Input
                    type="tel"
                    inputMode="numeric"
                    value={testPhone}
                    onChange={(ev) => setTestPhone(ev.target.value)}
                    placeholder="62812…"
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendTest()}
                  >
                    Kirim tes
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={confirmLabel}
        variant={
          confirm?.kind !== 'active' || !confirm.isActive
            ? 'destructive'
            : 'default'
        }
        showReason={false}
        busy={confirmBusy}
        onConfirm={runConfirm}
        onCancel={() => (!confirmBusy ? setConfirm(null) : undefined)}
      />
    </div>
  )
}
