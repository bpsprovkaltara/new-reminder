import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { DatePicker } from '@/components/ui/date-picker'
import { FilterBar } from '@/components/ui/filter-bar'
import { FilterChips } from '@/components/FilterChips'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FormSheet } from '@/components/form-sheet'
import { FormField } from '@/components/ui/form-field'
import { dateToIsoDate, isoDateToDate, normalizeTime } from '@/lib/form-date'
import { StatusBadge } from '@/components/ui/status-badge'
import { Textarea } from '@/components/ui/textarea'
import { TablePagination } from '@/components/ui/table-pagination'
import { useToast } from '@/hooks/use-toast'
import { Plus } from 'lucide-react'
import { parseDaysJson } from '../api'
import { DayOfWeekPicker, DAY_LABELS } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete, RowActionDetail } from '../components/row-actions'
import { activeTone } from '../lib/status-tone'
import { fadeIn } from '../lib/motion'
import type {
  Reminder as SharedReminder,
  ReminderAckMode,
  ReminderFollowupStrategy,
  ReminderScheduleType,
} from '@new-reminder/shared'
import {
  useCreateReminder,
  useDeleteReminder,
  useReminders,
  useWhatsappBots,
} from '../queries'

const PAGE_SIZE = 10
const DEFAULT_FILTER = 'active'

export const Route = createFileRoute('/_authenticated/reminders')({
  staticData: { label: 'Reminder' },
  component: RemindersPage,
})

export type ReminderRow = SharedReminder

function formatScheduleCell(r: ReminderRow): string {
  const type = r.scheduleType
  if (type === 'once') return `Sekali (${r.onceDate ?? '-'})`
  if (type === 'monthly') {
    if (r.monthlyDayRule === 'first_workday') return 'Bulanan (Hari kerja 1)'
    if (r.monthlyDayRule === 'last_workday') return 'Bulanan (Hari kerja terakhir)'
    return `Bulanan (Tgl ${r.monthlyDayRule ?? '-'})`
  }
  return parseDaysJson(r.days)
    .map((d) => DAY_LABELS[d])
    .join(', ')
}

function formatAckLabel(ackMode: ReminderAckMode | null | undefined): string {
  if (!ackMode) return 'Default'
  if (ackMode === 'any_reply') return 'Balasan bebas'
  if (ackMode === 'keyword') return 'Kata kunci'
  return 'Satu arah'
}

export function RemindersPage() {
  const navigate = useNavigate()
  const openReminder = (id: string) =>
    void navigate({ to: '/reminder/$id', params: { id } })
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>(DEFAULT_FILTER)
  const [page, setPage] = useState(0)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ReminderRow | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const { toast } = useToast()
  const remindersQuery = useReminders()
  const botsQuery = useWhatsappBots()
  const activeBots = (botsQuery.data?.bots ?? []).filter((b) => b.adminState === 'active')
  const createReminder = useCreateReminder()
  const deleteReminder = useDeleteReminder(deleteTarget?.id ?? '')

  const [newId, setNewId] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newBotId, setNewBotId] = useState('')
  const [newTime, setNewTime] = useState('08:00')
  const [scheduleType, setScheduleType] = useState<ReminderScheduleType>('weekly')
  const [onceDate, setOnceDate] = useState('')
  const [monthlyDayRule, setMonthlyDayRule] = useState('1')
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])
  const [newTemplate, setNewTemplate] = useState(
    '🔔 *Pengingat: {title}*\n─────────────────────\nHalo *{name}*, mohon segera menyelesaikan agenda ini.\n\nBalas pesan ini jika sudah selesai ✅',
  )
  const [followupTemplate, setFollowupTemplate] = useState('')
  const [confirmedTemplate, setConfirmedTemplate] = useState('')
  const [ackMode, setAckMode] = useState<'inherit' | ReminderAckMode>('inherit')
  const [ackKeywords, setAckKeywords] = useState('')
  const [followupStrategy, setFollowupStrategy] = useState<'inherit' | ReminderFollowupStrategy>('inherit')
  const [followupIntervalMinutes, setFollowupIntervalMinutes] = useState('15')
  const [followupIntervals, setFollowupIntervals] = useState('5, 8, 13, 21')
  const [maxFollowups, setMaxFollowups] = useState('1')
  const [respectHolidays, setRespectHolidays] = useState(true)
  const [respectWorkingDays, setRespectWorkingDays] = useState(true)
  const [respectMute, setRespectMute] = useState(true)
  const [newTarget, setNewTarget] = useState<'all_active' | 'custom'>('all_active')

  const rows = remindersQuery.data ?? []
  const listBusy = remindersQuery.isFetching
  const listError = remindersQuery.error?.message ?? null
  const sheetError = formError ?? createReminder.error?.message ?? null

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setFormError(null)
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    if (scheduleType === 'weekly' && dayBits.length === 0) {
      setFormError('Pilih minimal satu hari.')
      return
    }
    if (scheduleType === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(onceDate.trim())) {
      setFormError('Masukkan tanggal YYYY-MM-DD untuk jadwal sekali.')
      return
    }
    const parsedKeywords = ackKeywords
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (ackMode === 'keyword' && parsedKeywords.length === 0) {
      setFormError('Masukkan minimal satu kata kunci konfirmasi.')
      return
    }
    const parsedIntervals = followupIntervals
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 1440)
    if (followupStrategy === 'progressive' && parsedIntervals.length === 0) {
      setFormError('Masukkan minimal satu angka interval progresif (menit).')
      return
    }

    const createdId = newId.trim()
    setFormError(null)
    try {
      const created = await createReminder.mutateAsync({
        id: createdId,
        title: newTitle.trim(),
        time: normalizeTime(newTime) || newTime,
        scheduleType,
        onceDate: scheduleType === 'once' ? onceDate.trim() : null,
        monthlyDayRule: scheduleType === 'monthly' ? monthlyDayRule : null,
        days: scheduleType === 'weekly' ? dayBits : [1, 2, 3, 4, 5],
        messageTemplate: newTemplate,
        followupTemplate: followupTemplate.trim() || null,
        confirmedTemplate: confirmedTemplate.trim() || null,
        ackMode: ackMode === 'inherit' ? null : ackMode,
        ackKeywords: ackMode === 'keyword' ? parsedKeywords : null,
        followupStrategy: followupStrategy === 'inherit' ? null : followupStrategy,
        followupIntervalMinutes:
          followupStrategy === 'periodic' ? Number(followupIntervalMinutes) || 15 : null,
        followupIntervals: followupStrategy === 'progressive' ? parsedIntervals : null,
        target: newTarget,
        maxFollowups: Number.parseInt(maxFollowups, 10) || 0,
        respectHolidays,
        respectWorkingDays,
        respectMute,
        isActive: true,
        ...(newBotId ? { botId: newBotId } : {}),
      })
      setNewId('')
      setNewTitle('')
      setNewBotId('')
      setSheetOpen(false)
      toast({
        title: created.revived
          ? 'Reminder dibuat ulang dari ID yang pernah dihapus. Peserta lama dikosongkan; riwayat pengiriman tetap.'
          : 'Reminder dibuat.',
      })
      openReminder(createdId)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    try {
      const res = await deleteReminder.mutateAsync()
      setDeleteTarget(null)
      toast({
        title: res.softDeleted
          ? 'Reminder dihapus. Riwayat pengiriman tetap disimpan.'
          : 'Reminder dihapus.',
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const term = search.trim().toLowerCase()
  const hasFilters = term !== '' || filter !== DEFAULT_FILTER
  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (filter === 'active' && !r.isActive) return false
        if (filter === 'inactive' && r.isActive) return false
        return r.id.toLowerCase().includes(term) || r.title.toLowerCase().includes(term)
      }),
    [rows, filter, term],
  )

  function resetFilters() {
    setSearch('')
    setFilter(DEFAULT_FILTER)
  }

  useEffect(() => {
    setPage(0)
  }, [filter, term, rows])

  const usePager = filtered.length > PAGE_SIZE
  const pageRows = usePager
    ? filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    : filtered

  const columns: DataTableColumn<ReminderRow>[] = useMemo(
    () => [
      {
        key: 'id',
        header: 'ID',
        cell: (r) => (
          <Button
            type="button"
            variant="link"
            className="h-auto p-0"
            onClick={() => openReminder(r.id)}
          >
            {r.id}
          </Button>
        ),
        className: 'font-mono text-xs',
      },
      {
        key: 'title',
        header: 'Judul / Ruang Lingkup',
        cell: (r) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span>{r.title}</span>
              <StatusBadge variant={r.scope === 'personal' ? 'pending' : 'draft'}>
                {r.scope === 'personal' ? 'Pribadi' : 'Organisasi'}
              </StatusBadge>
            </div>
            {r.scope === 'personal' ? (
              <p className="text-xs text-muted-foreground">
                Pemilik: {r.ownerName ?? r.ownerPhone ?? '—'}
                {r.deliverySummary
                  ? ` · Terkirim ${r.deliverySummary.sent} · Selesai ${r.deliverySummary.completed}`
                  : ''}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        key: 'time',
        header: 'Jam',
        cell: (r) => r.time,
        className: 'whitespace-nowrap',
      },
      {
        key: 'schedule',
        header: 'Jadwal',
        cell: (r) => formatScheduleCell(r),
        className: 'text-muted-foreground',
      },
      {
        key: 'ack',
        header: 'Konfirmasi',
        cell: (r) => formatAckLabel(r.ackMode),
        className: 'text-muted-foreground text-xs',
      },
      {
        key: 'sender',
        header: 'Pengirim',
        cell: (r) => r.botName ?? r.botId ?? '—',
        className: 'text-xs text-muted-foreground',
      },
      {
        key: 'target',
        header: 'Target',
        cell: (r) =>
          r.scope === 'personal'
            ? (r.ownerPhone ?? 'Pribadi')
            : `${r.target}${r.target === 'custom' && r.participantCount != null ? ` (${r.participantCount})` : ''}`,
      },
      {
        key: 'status',
        header: 'Status',
        cell: (r) =>
          !r.isActive && r.autoPausedAt ? (
            <StatusBadge variant="pending">Dijeda otomatis</StatusBadge>
          ) : (
            <StatusBadge variant={activeTone(r.isActive)}>
              {r.isActive ? 'Aktif' : 'Off'}
            </StatusBadge>
          ),
      },
    ],
    [navigate],
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reminder"
        description="Kelola definisi reminder organisasi"
        action={
          <FormSheet
            open={sheetOpen}
            onOpenChange={handleSheetOpenChange}
            size="lg"
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Buat Reminder
              </Button>
            }
            title="Buat reminder baru"
            description="Jadwal memakai timezone Asia/Makassar."
            error={sheetError}
            busy={createReminder.isPending}
            submitLabel="Simpan reminder"
            onSubmit={(e) => void onCreate(e)}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="reminder-new-id" label="ID (unik, tanpa spasi)">
                <Input
                  id="reminder-new-id"
                  value={newId}
                  onChange={(ev) => setNewId(ev.target.value)}
                  required
                  placeholder="laporan_bulanan"
                  autoComplete="off"
                />
              </FormField>
              <FormField id="reminder-new-title" label="Judul">
                <Input
                  id="reminder-new-title"
                  value={newTitle}
                  onChange={(ev) => setNewTitle(ev.target.value)}
                  required
                />
              </FormField>
              <FormField id="reminder-new-schedule-type" label="Tipe Jadwal">
                <Select
                  value={scheduleType}
                  onValueChange={(v) => setScheduleType(v as ReminderScheduleType)}
                >
                  <SelectTrigger id="reminder-new-schedule-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="weekly">Mingguan (weekly)</SelectItem>
                    <SelectItem value="once">Sekali (once)</SelectItem>
                    <SelectItem value="monthly">Bulanan (monthly)</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="reminder-new-time" label="Jam">
                <Input
                  id="reminder-new-time"
                  type="time"
                  step={60}
                  value={newTime}
                  onChange={(ev) => setNewTime(ev.target.value)}
                  required
                />
              </FormField>
            </div>

            {scheduleType === 'weekly' ? (
              <FormField label="Hari" className={fadeIn}>
                <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
              </FormField>
            ) : null}

            {scheduleType === 'once' ? (
              <FormField
                id="reminder-new-once-date"
                label="Tanggal"
                className={fadeIn}
              >
                <DatePicker
                  id="reminder-new-once-date"
                  date={isoDateToDate(onceDate)}
                  onChange={(value) => setOnceDate(value ? dateToIsoDate(value) : '')}
                />
              </FormField>
            ) : null}

            {scheduleType === 'monthly' ? (
              <FormField
                id="reminder-new-monthly-rule"
                label="Aturan Hari Bulanan"
                hint="Pilih tanggal 1–31, hari kerja pertama, atau hari kerja terakhir."
                className={fadeIn}
              >
                <Select value={monthlyDayRule} onValueChange={setMonthlyDayRule}>
                  <SelectTrigger id="reminder-new-monthly-rule">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="first_workday">
                      Hari kerja pertama (first_workday)
                    </SelectItem>
                    <SelectItem value="last_workday">
                      Hari kerja terakhir (last_workday)
                    </SelectItem>
                    {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
                      <SelectItem key={d} value={d}>
                        Tanggal {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="reminder-new-target" label="Target">
                <Select
                  value={newTarget}
                  onValueChange={(v) =>
                    setNewTarget(v as 'all_active' | 'custom')
                  }
                >
                  <SelectTrigger id="reminder-new-target">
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
                <FormField id="reminder-new-bot" label="Pengirim WhatsApp">
                  <Select
                    value={newBotId || activeBots.find((b) => b.isPrimary)?.id || activeBots[0]?.id || ''}
                    onValueChange={setNewBotId}
                  >
                    <SelectTrigger id="reminder-new-bot" aria-label="Pilih pengirim WhatsApp">
                      <SelectValue placeholder="Pilih bot pengirim" />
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

              <FormField id="reminder-new-ack-mode" label="Mode Konfirmasi">
                <Select
                  value={ackMode}
                  onValueChange={(v) => setAckMode(v as typeof ackMode)}
                >
                  <SelectTrigger id="reminder-new-ack-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inherit">Ikuti default global</SelectItem>
                    <SelectItem value="any_reply">Balasan apa saja (any_reply)</SelectItem>
                    <SelectItem value="keyword">Kata kunci (keyword)</SelectItem>
                    <SelectItem value="none">Satu arah tanpa konfirmasi (none)</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>

              {ackMode === 'keyword' ? (
                <FormField
                  id="reminder-new-ack-keywords"
                  label="Kata kunci konfirmasi"
                  hint="Pisahkan dengan koma, mis. sudah, selesai, ok"
                  className={`sm:col-span-2 ${fadeIn}`}
                >
                  <Input
                    id="reminder-new-ack-keywords"
                    value={ackKeywords}
                    onChange={(ev) => setAckKeywords(ev.target.value)}
                    placeholder="sudah, selesai, ok"
                  />
                </FormField>
              ) : null}

              <FormField id="reminder-new-followup-strategy" label="Strategi Follow-up">
                <Select
                  value={followupStrategy}
                  onValueChange={(v) => setFollowupStrategy(v as typeof followupStrategy)}
                >
                  <SelectTrigger id="reminder-new-followup-strategy">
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

              <FormField id="reminder-new-max-followups" label="Maks Follow-up">
                <Input
                  id="reminder-new-max-followups"
                  type="number"
                  min={0}
                  max={20}
                  value={maxFollowups}
                  onChange={(ev) => setMaxFollowups(ev.target.value)}
                />
              </FormField>

              {followupStrategy === 'periodic' ? (
                <FormField
                  id="reminder-new-followup-interval"
                  label="Interval Periodik (menit)"
                  className={`sm:col-span-2 ${fadeIn}`}
                >
                  <Input
                    id="reminder-new-followup-interval"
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
                  id="reminder-new-followup-intervals"
                  label="Interval Progresif (menit, dipisah koma)"
                  className={`sm:col-span-2 ${fadeIn}`}
                >
                  <Input
                    id="reminder-new-followup-intervals"
                    value={followupIntervals}
                    onChange={(ev) => setFollowupIntervals(ev.target.value)}
                    placeholder="5, 8, 13, 21"
                  />
                </FormField>
              ) : null}
            </div>

            <div className="space-y-2 rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground">
                Aturan Pengecualian
              </p>
              <div className="flex flex-wrap gap-4">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="reminder-new-respect-holidays"
                    checked={respectHolidays}
                    onCheckedChange={(v) => setRespectHolidays(v === true)}
                  />
                  <Label htmlFor="reminder-new-respect-holidays" className="text-sm font-normal">
                    Lewati hari libur
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="reminder-new-respect-workdays"
                    checked={respectWorkingDays}
                    onCheckedChange={(v) => setRespectWorkingDays(v === true)}
                  />
                  <Label htmlFor="reminder-new-respect-workdays" className="text-sm font-normal">
                    Hormati hari kerja pegawai
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="reminder-new-respect-mute"
                    checked={respectMute}
                    onCheckedChange={(v) => setRespectMute(v === true)}
                  />
                  <Label htmlFor="reminder-new-respect-mute" className="text-sm font-normal">
                    Hormati mute / cuti
                  </Label>
                </div>
              </div>
            </div>

            <FormField
              id="reminder-new-template"
              label="Template pesan awal"
              hint={
                <>
                  Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>,{' '}
                  <code>{'{maxpengingat}'}</code>
                </>
              }
            >
              <Textarea
                id="reminder-new-template"
                rows={4}
                value={newTemplate}
                onChange={(ev) => setNewTemplate(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="reminder-new-followup-template"
              label="Template follow-up khusus (opsional)"
              hint="Kosongkan untuk memakai template global. Variabel: {count}, {max}, {title}, {name}."
            >
              <Textarea
                id="reminder-new-followup-template"
                rows={2}
                value={followupTemplate}
                onChange={(ev) => setFollowupTemplate(ev.target.value)}
                placeholder="Kosongkan untuk memakai default global"
              />
            </FormField>

            <FormField
              id="reminder-new-confirmed-template"
              label="Template konfirmasi khusus (opsional)"
              hint="Kosongkan untuk memakai template global. Variabel: {title}, {name}, {time}."
            >
              <Textarea
                id="reminder-new-confirmed-template"
                rows={2}
                value={confirmedTemplate}
                onChange={(ev) => setConfirmedTemplate(ev.target.value)}
                placeholder="Kosongkan untuk memakai default global"
              />
            </FormField>
          </FormSheet>
        }
      />

      <FilterBar
        variant="surface"
        aria-label="Filter reminder"
        columns={2}
        onReset={hasFilters ? resetFilters : undefined}
        filters={[
          {
            type: 'search',
            id: 'reminders-search',
            label: 'Cari ID atau judul',
            value: search,
            onChange: setSearch,
          },
        ]}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FilterChips
            label="Status reminder"
            value={filter}
            onChange={(v) => setFilter(v as typeof filter)}
            options={[
              { value: 'active', label: 'Aktif' },
              { value: 'inactive', label: 'Nonaktif' },
              { value: 'all', label: 'Semua' },
            ]}
          />
          <RefreshButton
            onClick={() => void remindersQuery.refetch()}
            busy={listBusy}
          />
        </div>
      </FilterBar>
      {listError && !sheetOpen ? (
        <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
          {listError}
        </p>
      ) : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={listBusy && rows.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<ReminderRow>
              columns={columns}
              rows={pageRows}
              loading={listBusy}
              getRowKey={(r) => r.id}
              rowActions={(r) => (
                <>
                  <RowActionDetail onClick={() => openReminder(r.id)} />
                  <RowActionDelete
                    onClick={() => setDeleteTarget(r)}
                    disabled={listBusy}
                    label="Hapus reminder"
                  />
                </>
              )}
              footer={
                usePager ? (
                  <TablePagination
                    page={page + 1}
                    pageSize={PAGE_SIZE}
                    total={filtered.length}
                    onPageChange={(next) => setPage(next - 1)}
                  />
                ) : null
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Hapus reminder?"
        description={
          deleteTarget ? (
            <>
              Reminder <strong>{deleteTarget.title}</strong> akan dihapus dari
              daftar. Riwayat pengiriman, jika ada, tetap disimpan.
            </>
          ) : null
        }
        confirmLabel="Hapus"
        busy={deleteReminder.isPending}
        showReason={false}
        onConfirm={confirmDelete}
        onCancel={() => (!deleteReminder.isPending ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}
