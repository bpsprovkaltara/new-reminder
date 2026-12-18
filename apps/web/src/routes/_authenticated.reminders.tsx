import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FormSheet } from '@/components/form-sheet'
import { FormField } from '@/components/ui/form-field'
import { normalizeTime } from '@/lib/form-date'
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
import type { Reminder as SharedReminder } from '@new-reminder/shared'
import {
  useCreateReminder,
  useDeleteReminder,
  useReminders,
} from '../queries'

const PAGE_SIZE = 10

export const Route = createFileRoute('/_authenticated/reminders')({
  staticData: { label: 'Reminder' },
  component: RemindersPage,
})

export type ReminderRow = SharedReminder

export function RemindersPage() {
  const navigate = useNavigate()
  const openReminder = (id: string) =>
    void navigate({ to: '/reminder/$id', params: { id } })
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all')
  const [page, setPage] = useState(0)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ReminderRow | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const { toast } = useToast()
  const remindersQuery = useReminders()
  const createReminder = useCreateReminder()
  const deleteReminder = useDeleteReminder(deleteTarget?.id ?? '')

  const [newId, setNewId] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newTime, setNewTime] = useState('07:25')
  const [newTemplate, setNewTemplate] = useState(
    '🔔 *Reminder: {title}*\n─────────────────────\nHalo *{name}*, ini pengingat untukmu.\n\nBalas *1* jika sudah selesai ✅\n_Maks pengingat susulan: {maxpengingat}×_',
  )
  const [newTarget, setNewTarget] = useState<'all_active' | 'custom'>(
    'all_active',
  )
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])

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
    if (dayBits.length === 0) {
      setFormError('Pilih minimal satu hari.')
      return
    }
    const createdId = newId.trim()
    setFormError(null)
    try {
      await createReminder.mutateAsync({
        id: createdId,
        title: newTitle.trim(),
        time: normalizeTime(newTime) || newTime,
        days: dayBits,
        messageTemplate: newTemplate,
        target: newTarget,
        maxFollowups: 1,
        isActive: true,
      })
      setNewId('')
      setNewTitle('')
      setSheetOpen(false)
      toast({ title: 'Reminder dibuat.' })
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
          ? 'Reminder dinonaktifkan (punya riwayat pengiriman).'
          : 'Reminder dihapus.',
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (filter === 'active') return r.isActive
        if (filter === 'inactive') return !r.isActive
        return true
      }),
    [rows, filter],
  )

  useEffect(() => {
    setPage(0)
  }, [filter, rows])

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
      { key: 'title', header: 'Judul', cell: (r) => r.title },
      {
        key: 'time',
        header: 'Jam',
        cell: (r) => r.time,
        className: 'whitespace-nowrap',
      },
      {
        key: 'days',
        header: 'Hari',
        cell: (r) =>
          parseDaysJson(r.days)
            .map((d) => DAY_LABELS[d])
            .join(', '),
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
        description="Kelola definisi reminder"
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
                  placeholder="contoh_custom"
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
            </div>
            <FormField label="Hari">
              <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
            </FormField>
            <FormField
              id="reminder-new-template"
              label="Template pesan"
              hint={
                <>
                  Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>,{' '}
                  <code>{'{maxpengingat}'}</code>
                </>
              }
            >
              <Textarea
                id="reminder-new-template"
                rows={6}
                value={newTemplate}
                onChange={(ev) => setNewTemplate(ev.target.value)}
                required
              />
            </FormField>
          </FormSheet>
        }
      />

      <FilterBar
        onSubmit={() => {
          setPage(0)
          void remindersQuery.refetch()
        }}
        onReset={() => {
          setFilter('all')
          setPage(0)
        }}
        submitLabel="Terapkan"
        submitDisabled={listBusy}
        aria-label="Filter reminder"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <FormField
            id="reminders-filter-status"
            label="Filter status"
            className="min-w-0 flex-1"
          >
            <Select
              value={filter}
              onValueChange={(v) => setFilter(v as typeof filter)}
            >
              <SelectTrigger id="reminders-filter-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Semua</SelectItem>
                <SelectItem value="active">Aktif</SelectItem>
                <SelectItem value="inactive">Nonaktif</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
          <RefreshButton
            onClick={() => void remindersQuery.refetch()}
            busy={listBusy}
          />
        </div>
      </FilterBar>
      {listError && !sheetOpen ? (
        <p className="text-sm text-destructive" role="alert">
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
              Reminder <strong>{deleteTarget.title}</strong> akan dihapus jika
              belum punya riwayat, atau dinonaktifkan (soft-delete) jika sudah
              pernah dikirim.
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
