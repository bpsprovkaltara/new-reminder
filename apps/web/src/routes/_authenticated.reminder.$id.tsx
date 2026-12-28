import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { FormField } from '@/components/ui/form-field'
import { FormSection } from '@/components/ui/form-section'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { EmptyState } from '@/components/patterns/empty-state'
import { DatePicker } from '@/components/ui/date-picker'
import { format } from 'date-fns'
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
import { ApiError, parseDaysJson, previewTemplate } from '../api'
import { DayOfWeekPicker } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import { WhatsAppMessagePreview } from '../components/WhatsAppMessagePreview'
import { activeTone } from '../lib/status-tone'
import { fadeIn } from '../lib/motion'
import {
  useDeleteReminderDetail,
  useReminderDetail,
  useReminderParticipants,
  useRemoveReminderParticipant,
  useTestReminder,
  useToggleReminderActive,
  useUpdateReminderDetail,
  useWhatsappBots,
} from '../queries'

// Local-midnight Date from YYYY-MM-DD so the calendar day never shifts with timezone.
function parseYmd(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}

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
  scope?: 'organization' | 'personal'
  ownerPhone?: string | null
  ownerName?: string | null
  title: string
  time: string
  scheduleType?: 'once' | 'weekly' | 'monthly'
  onceDate?: string | null
  monthlyDayRule?: string | null
  days: number[] | string
  messageTemplate: string
  followupTemplate?: string | null
  confirmedTemplate?: string | null
  ackMode?: 'any_reply' | 'keyword' | 'none' | null
  ackKeywords?: string[] | null
  followupStrategy?: 'none' | 'periodic' | 'progressive' | null
  followupIntervalMinutes?: number | null
  followupIntervals?: number[] | null
  target: string
  maxFollowups: number
  respectHolidays?: boolean
  respectWorkingDays?: boolean
  respectMute?: boolean
  unansweredStreak?: number
  autoPausedAt?: string | null
  deliverySummary?: {
    sent: number
    failed: number
    skipped: number
    expired: number
    completed: number
  }
  isActive: boolean
  botId?: string | null
  botName?: string | null
}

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
  const [scheduleType, setScheduleType] = useState<'once' | 'weekly' | 'monthly'>('weekly')
  const [onceDate, setOnceDate] = useState('')
  const [monthlyDayRule, setMonthlyDayRule] = useState('1')
  const [messageTemplate, setMessageTemplate] = useState('')
  const [followupTemplate, setFollowupTemplate] = useState('')
  const [confirmedTemplate, setConfirmedTemplate] = useState('')
  const [ackMode, setAckMode] = useState<'inherit' | 'any_reply' | 'keyword' | 'none'>('inherit')
  const [ackKeywords, setAckKeywords] = useState('')
  const [followupStrategy, setFollowupStrategy] = useState<'inherit' | 'none' | 'periodic' | 'progressive'>('inherit')
  const [followupIntervalMinutes, setFollowupIntervalMinutes] = useState('15')
  const [followupIntervals, setFollowupIntervals] = useState('5, 8, 13, 21')
  const [respectHolidays, setRespectHolidays] = useState(true)
  const [respectWorkingDays, setRespectWorkingDays] = useState(true)
  const [respectMute, setRespectMute] = useState(true)
  const [target, setTarget] = useState<'all_active' | 'custom'>('all_active')
  const [botId, setBotId] = useState<string>('')
  const [maxFollowups, setMaxFollowups] = useState(1)
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])
  const [phonesToAdd, setPhonesToAdd] = useState('')
  const [previewName, setPreviewName] = useState('Budi')
  const [testPhone, setTestPhone] = useState('')
  const [testActivationNotice, setTestActivationNotice] = useState<{
    message: string
    botName?: string
    botPhone?: string | null
    activationLink?: string | null
  } | null>(null)
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const { toast: showToast } = useToast()
  const detailQuery = useReminderDetail<{
    reminder?: ReminderDetail
    participants?: string[]
  }>(id)
  const botsQuery = useWhatsappBots()
  const activeBots = (botsQuery.data?.bots ?? []).filter((b) => b.adminState === 'active')
  const updateReminder = useUpdateReminderDetail(id)
  const addParticipantMutation = useReminderParticipants(id)
  const removeParticipantMutation = useRemoveReminderParticipant(id)
  const testReminder = useTestReminder(id)
  const toggleActive = useToggleReminderActive(id)
  const deleteReminder = useDeleteReminderDetail(id)
  const queryBusy = detailQuery.isFetching

  useEffect(() => {
    const res = detailQuery.data
    if (!res) return
      const r = res.reminder
      if (!r) return
      setReminder(r)
      setParticipants(res.participants ?? [])
      setTitle(r.title)
      setTime(r.time)
      setScheduleType(r.scheduleType ?? 'weekly')
      setOnceDate(r.onceDate ?? '')
      setMonthlyDayRule(r.monthlyDayRule ?? '1')
      setMessageTemplate(r.messageTemplate)
      setFollowupTemplate(r.followupTemplate ?? '')
      setConfirmedTemplate(r.confirmedTemplate ?? '')
      setAckMode(r.ackMode ?? 'inherit')
      setAckKeywords(Array.isArray(r.ackKeywords) ? r.ackKeywords.join(', ') : '')
      setFollowupStrategy(r.followupStrategy ?? 'inherit')
      setFollowupIntervalMinutes(String(r.followupIntervalMinutes ?? 15))
      setFollowupIntervals(
        Array.isArray(r.followupIntervals) && r.followupIntervals.length > 0
          ? r.followupIntervals.join(', ')
          : '5, 8, 13, 21',
      )
      setRespectHolidays(r.respectHolidays ?? true)
      setRespectWorkingDays(r.respectWorkingDays ?? true)
      setRespectMute(r.respectMute ?? true)
      setTarget(r.target === 'custom' ? 'custom' : 'all_active')
      setBotId(r.botId ?? '')
      setMaxFollowups(r.maxFollowups)
      setDayBits(parseDaysJson(r.days))
  }, [detailQuery.data])

  async function onSave(e: FormEvent) {
    e.preventDefault()
    if (!reminder) return
    if (scheduleType === 'once' && !onceDate.trim()) {
      setError('Tanggal wajib diisi untuk jadwal sekali.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const parsedKeywords = ackKeywords
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const parsedIntervals = followupIntervals
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 1440)
      await updateReminder.mutateAsync({
        title,
        time,
        scheduleType,
        onceDate: scheduleType === 'once' ? onceDate.trim() : null,
        monthlyDayRule: scheduleType === 'monthly' ? monthlyDayRule : null,
        days: dayBits,
        messageTemplate,
        followupTemplate: followupTemplate.trim() || null,
        confirmedTemplate: confirmedTemplate.trim() || null,
        ackMode: ackMode === 'inherit' ? null : ackMode,
        ackKeywords: ackMode === 'keyword' ? parsedKeywords : null,
        followupStrategy: followupStrategy === 'inherit' ? null : followupStrategy,
        followupIntervalMinutes:
          followupStrategy === 'periodic' ? Number(followupIntervalMinutes) || 15 : null,
        followupIntervals: followupStrategy === 'progressive' ? parsedIntervals : null,
        respectHolidays,
        respectWorkingDays,
        respectMute,
        target,
        maxFollowups,
        ...(botId && botId !== (reminder.botId ?? '') ? { botId } : {}),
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
    setTestActivationNotice(null)
    try {
      const res = await testReminder.mutateAsync(phone)
      showToast({
        title: 'Tes diantrekan.',
        description: `deliveryId: ${res.deliveryId ?? '—'}`,
      })
    } catch (err) {
      if (err instanceof ApiError && err.body && typeof err.body === 'object') {
        const body = err.body as Record<string, unknown>
        if (body.error === 'recipient_unverified_for_bot') {
          const botName = typeof body.botName === 'string' ? body.botName : reminder?.botName ?? undefined
          const botPhone = typeof body.botPhone === 'string' ? body.botPhone : null
          const activationLink =
            typeof body.activationLink === 'string'
              ? body.activationLink
              : botPhone
                ? `https://wa.me/${botPhone}?text=${encodeURIComponent('Halo')}`
                : null
          const msg =
            typeof body.message === 'string'
              ? body.message
              : `Nomor penerima belum terverifikasi untuk pengirim ${botName ?? 'bot ini'}. Minta penerima mengirim pesan pertama ke bot tersebut terlebih dahulu.`
          setTestActivationNotice({
            message: msg,
            botName,
            botPhone,
            activationLink,
          })
          return
        }
      }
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
            ? 'Reminder dihapus. Riwayat pengiriman tetap disimpan.'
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
  if (reminder.scope === 'personal') {
    const summary = reminder.deliverySummary ?? {
      sent: 0,
      failed: 0,
      skipped: 0,
      expired: 0,
      completed: 0,
    }
    return (
      <div className="space-y-6">
        <PageHeader
          title={`Pengingat Pribadi: ${reminder.id}`}
          description="Konten judul dan isi pesan pengingat pribadi disamarkan demi privasi pegawai."
          action={
            <Button type="button" variant="outline" size="sm" onClick={goList}>
              <ChevronLeft className="mr-1 h-4 w-4" />
              Kembali
            </Button>
          }
        />

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <span>{reminder.title}</span>
              {!reminder.isActive && reminder.autoPausedAt ? (
                <StatusBadge variant="pending">Dijeda otomatis</StatusBadge>
              ) : (
                <StatusBadge variant={activeTone(reminder.isActive)}>
                  {reminder.isActive ? 'Aktif' : 'Off'}
                </StatusBadge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs text-muted-foreground">Pemilik</p>
              <p className="text-sm font-medium">
                {reminder.ownerName ?? '—'}{' '}
                {reminder.ownerPhone ? (
                  <span className="font-mono text-xs text-muted-foreground">
                    ({reminder.ownerPhone})
                  </span>
                ) : null}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Tipe Jadwal & Jam</p>
              <p className="text-sm font-medium">
                {reminder.scheduleType ?? 'weekly'} · {reminder.time}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Streak Tidak Dibalas</p>
              <p className="text-sm font-medium">{reminder.unansweredStreak ?? 0}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Kesehatan Pengiriman (Agregat)</p>
              <p className="text-sm font-medium">
                Terkirim: {summary.sent} · Selesai: {summary.completed} · Gagal: {summary.failed} · Dilewati: {summary.skipped} · Kedaluwarsa: {summary.expired}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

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
        Reminder <strong>{reminder.title}</strong> akan dihapus dari daftar.
        Riwayat pengiriman, jika ada, tetap disimpan.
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

      {error ? (
        <p className={`text-sm text-destructive ${fadeIn}`}>{error}</p>
      ) : null}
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
                <div className="grid gap-4 md:grid-cols-2">
                  <FormField id="reminder-title" label="Judul">
                    <Input
                      id="reminder-title"
                      value={title}
                      onChange={(ev) => setTitle(ev.target.value)}
                      required
                    />
                  </FormField>
                  <FormField id="reminder-time" label="Jam (HH:MM)">
                    <Input
                      id="reminder-time"
                      value={time}
                      onChange={(ev) => setTime(ev.target.value)}
                      required
                    />
                  </FormField>
                  <FormField id="reminder-target" label="Target">
                    <Select
                      value={target}
                      onValueChange={(v) =>
                        setTarget(v as 'all_active' | 'custom')
                      }
                    >
                      <SelectTrigger id="reminder-target">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all_active">
                          Semua user aktif
                        </SelectItem>
                        <SelectItem value="custom">Kustom (peserta)</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>
                  {activeBots.length > 0 ? (
                    <FormField id="reminder-bot" label="Pengirim WhatsApp">
                      <Select value={botId} onValueChange={setBotId}>
                        <SelectTrigger id="reminder-bot" aria-label="Pilih pengirim WhatsApp">
                          <SelectValue placeholder={reminder.botName ?? reminder.botId ?? 'Pilih bot'} />
                        </SelectTrigger>
                        <SelectContent>
                          {activeBots.map((bot) => (
                            <SelectItem key={bot.id} value={bot.id}>
                              {bot.name}
                              {bot.phone ? ` (${bot.phone})` : ''}
                              {bot.isPrimary ? ' · Utama' : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormField>
                  ) : null}
                  <FormField id="reminder-max-followups" label="Max follow-up">
                    <Input
                      id="reminder-max-followups"
                      type="number"
                      min={0}
                      value={maxFollowups}
                      onChange={(ev) =>
                        setMaxFollowups(
                          Number.parseInt(ev.target.value, 10) || 0,
                        )
                      }
                    />
                  </FormField>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <FormField id="reminder-schedule-type" label="Tipe Jadwal">
                    <Select value={scheduleType} onValueChange={(v) => setScheduleType(v as 'once' | 'weekly' | 'monthly')}>
                      <SelectTrigger id="reminder-schedule-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="weekly">Mingguan (weekly)</SelectItem>
                        <SelectItem value="once">Sekali (once)</SelectItem>
                        <SelectItem value="monthly">Bulanan (monthly)</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>
                  <FormField id="reminder-ack-mode" label="Mode Konfirmasi">
                    <Select value={ackMode} onValueChange={(v) => setAckMode(v as 'inherit' | 'any_reply' | 'keyword' | 'none')}>
                      <SelectTrigger id="reminder-ack-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">Ikuti default global</SelectItem>
                        <SelectItem value="any_reply">Balasan apa saja (any_reply)</SelectItem>
                        <SelectItem value="keyword">Kata kunci (keyword)</SelectItem>
                        <SelectItem value="none">Satu arah (none)</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>
                  {ackMode === 'keyword' ? (
                    <FormField
                      id="reminder-ack-keywords"
                      label="Kata kunci konfirmasi"
                      className={`md:col-span-2 ${fadeIn}`}
                    >
                      <Input
                        id="reminder-ack-keywords"
                        value={ackKeywords}
                        onChange={(ev) => setAckKeywords(ev.target.value)}
                      />
                    </FormField>
                  ) : null}
                  <FormField id="reminder-followup-strategy" label="Strategi Follow-up">
                    <Select value={followupStrategy} onValueChange={(v) => setFollowupStrategy(v as 'inherit' | 'none' | 'periodic' | 'progressive')}>
                      <SelectTrigger id="reminder-followup-strategy">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">Ikuti default global</SelectItem>
                        <SelectItem value="none">Tanpa follow-up (none)</SelectItem>
                        <SelectItem value="periodic">Periodik (periodic)</SelectItem>
                        <SelectItem value="progressive">Progresif (progressive)</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>
                  {followupStrategy === 'periodic' ? (
                    <FormField
                      id="reminder-followup-interval"
                      label="Interval periodik (menit)"
                      className={fadeIn}
                    >
                      <Input
                        id="reminder-followup-interval"
                        type="number"
                        min={1}
                        max={1440}
                        value={followupIntervalMinutes}
                        onChange={(ev) => setFollowupIntervalMinutes(ev.target.value)}
                      />
                    </FormField>
                  ) : null}
                  {followupStrategy === 'progressive' ? (
                    <FormField
                      id="reminder-followup-intervals"
                      label="Interval progresif (menit)"
                      className={fadeIn}
                    >
                      <Input
                        id="reminder-followup-intervals"
                        value={followupIntervals}
                        onChange={(ev) => setFollowupIntervals(ev.target.value)}
                      />
                    </FormField>
                  ) : null}
                </div>
                {scheduleType === 'weekly' ? (
                  <FormField label="Hari (Asia/Makassar)" className={fadeIn}>
                    <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
                  </FormField>
                ) : null}
                {scheduleType === 'once' ? (
                  <FormField id="reminder-once-date" label="Tanggal" className={fadeIn}>
                    <DatePicker
                      id="reminder-once-date"
                      date={parseYmd(onceDate)}
                      onChange={(d) => setOnceDate(d ? format(d, 'yyyy-MM-dd') : '')}
                      clearable={false}
                    />
                  </FormField>
                ) : null}
                {scheduleType === 'monthly' ? (
                  <FormField
                    id="reminder-monthly-rule"
                    label="Aturan Hari Bulanan"
                    className={fadeIn}
                  >
                    <Select value={monthlyDayRule} onValueChange={(v) => setMonthlyDayRule(v)}>
                      <SelectTrigger id="reminder-monthly-rule">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="first_workday">Hari kerja pertama</SelectItem>
                        <SelectItem value="last_workday">Hari kerja terakhir</SelectItem>
                        {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
                          <SelectItem key={d} value={d}>
                            Tanggal {d}
                        </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                ) : null}
                <div className="flex flex-wrap gap-4 rounded-md border p-3">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="reminder-respect-holidays"
                      checked={respectHolidays}
                      onCheckedChange={(v) => setRespectHolidays(v === true)}
                    />
                    <Label htmlFor="reminder-respect-holidays" className="text-sm font-normal">
                      Lewati hari libur
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="reminder-respect-workdays"
                      checked={respectWorkingDays}
                      onCheckedChange={(v) => setRespectWorkingDays(v === true)}
                    />
                    <Label htmlFor="reminder-respect-workdays" className="text-sm font-normal">
                      Hormati hari kerja pegawai
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="reminder-respect-mute"
                      checked={respectMute}
                      onCheckedChange={(v) => setRespectMute(v === true)}
                    />
                    <Label htmlFor="reminder-respect-mute" className="text-sm font-normal">
                      Hormati mute / cuti
                    </Label>
                  </div>
                </div>
                <FormField
                  id="reminder-template"
                  label="Template pesan"
                  hint={
                    <>
                      Variabel: <code>{'{name}'}</code>,{' '}
                      <code>{'{title}'}</code>, <code>{'{maxpengingat}'}</code>
                    </>
                  }
                >
                  <Textarea
                    id="reminder-template"
                    rows={4}
                    value={messageTemplate}
                    onChange={(ev) => setMessageTemplate(ev.target.value)}
                    required
                  />
                </FormField>
                <FormField id="reminder-followup-template" label="Template follow-up khusus (opsional)">
                  <Textarea
                    id="reminder-followup-template"
                    rows={2}
                    value={followupTemplate}
                    onChange={(ev) => setFollowupTemplate(ev.target.value)}
                  />
                </FormField>
                <FormField id="reminder-confirmed-template" label="Template konfirmasi khusus (opsional)">
                  <Textarea
                    id="reminder-confirmed-template"
                    rows={2}
                    value={confirmedTemplate}
                    onChange={(ev) => setConfirmedTemplate(ev.target.value)}
                  />
                </FormField>
                <Button
                  type="submit"
                  loading={busy}
                  disabled={busy || (scheduleType === 'weekly' && dayBits.length === 0)}
                >
                  Simpan perubahan
                </Button>
              </form>
            </FormSection>

            <FormSection
              title="Preview pesan"
              description="Tampilan pesan dengan nama contoh"
            >
              <FormField id="reminder-preview-name" label="Nama contoh">
                <Input
                  id="reminder-preview-name"
                  value={previewName}
                  onChange={(ev) => setPreviewName(ev.target.value)}
                />
              </FormField>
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
                  <FormField
                    id="reminder-add-phones"
                    label="Tambah nomor (pisahkan koma/spasi)"
                  >
                    <Textarea
                      id="reminder-add-phones"
                      rows={2}
                      value={phonesToAdd}
                      onChange={(ev) => setPhonesToAdd(ev.target.value)}
                    />
                  </FormField>
                  <Button
                    type="button"
                    variant="outline"
                    loading={busy}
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
                <FormField id="reminder-test-phone" label="Nomor WhatsApp">
                  <Input
                    id="reminder-test-phone"
                    type="tel"
                    inputMode="numeric"
                    value={testPhone}
                    onChange={(ev) => setTestPhone(ev.target.value)}
                    placeholder="62812…"
                  />
                </FormField>
                <div className="flex items-end">
                  <Button
                    type="button"
                    loading={busy}
                    disabled={busy}
                    onClick={() => void sendTest()}
                  >
                    Kirim tes
                  </Button>
                </div>
              </div>
              {testActivationNotice ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
                >
                  <p className="font-medium text-destructive">
                    Penerima belum terverifikasi untuk{' '}
                    {testActivationNotice.botName ?? 'bot pengirim ini'}
                  </p>
                  <p className="text-muted-foreground">
                    {testActivationNotice.message}
                  </p>
                  {testActivationNotice.botPhone ? (
                    <p className="font-mono text-xs text-muted-foreground">
                      Nomor bot: +{testActivationNotice.botPhone}
                    </p>
                  ) : null}
                  {testActivationNotice.activationLink ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href={testActivationNotice.activationLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-medium text-primary underline underline-offset-4"
                      >
                        Buka tautan aktivasi WhatsApp ({testActivationNotice.activationLink})
                      </a>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (testActivationNotice.activationLink) {
                            void navigator.clipboard.writeText(
                              testActivationNotice.activationLink,
                            )
                            showToast({ title: 'Tautan aktivasi disalin.' })
                          }
                        }}
                      >
                        Salin tautan
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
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
