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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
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
  useTeams,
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
  const teamsQuery = useTeams()
  const createReminder = useCreateReminder()
  const deleteReminder = useDeleteReminder(deleteTarget?.id ?? '')

  const [newId, setNewId] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newTime, setNewTime] = useState('07:25')
  const [newTemplate, setNewTemplate] = useState(
    '🔔 *Reminder: {title}*\n─────────────────────\nHalo *{name}*, ini pengingat untukmu.\n\nBalas *1* jika sudah selesai ✅\n_Maks pengingat susulan: {maxpengingat}×_',
  )
  const [newTarget, setNewTarget] = useState<'all_active' | 'team' | 'custom'>(
    'all_active',
  )
  const [newTeamId, setNewTeamId] = useState<string>('')
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])

  const rows = remindersQuery.data ?? []
  const teams = teamsQuery.data ?? []
  const busy = remindersQuery.isFetching || createReminder.isPending
  const error =
    formError ?? remindersQuery.error?.message ?? createReminder.error?.message ?? null

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    const createdId = newId.trim()
    if (newTarget === 'team' && !newTeamId) {
      setFormError('Pilih tim terlebih dahulu')
      return
    }
    setFormError(null)
    try {
      await createReminder.mutateAsync({
        id: createdId,
        title: newTitle.trim(),
        time: newTime,
        days: dayBits,
        messageTemplate: newTemplate,
        target: newTarget,
        teamId: newTarget === 'team' ? newTeamId : null,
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
              <form
                className="mt-4 space-y-4"
                onSubmit={(e) => void onCreate(e)}
              >
                {error ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>ID (unik, tanpa spasi)</Label>
                    <Input
                      value={newId}
                      onChange={(ev) => setNewId(ev.target.value)}
                      required
                      placeholder="contoh_custom"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Judul</Label>
                    <Input
                      value={newTitle}
                      onChange={(ev) => setNewTitle(ev.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Jam (HH:MM)</Label>
                    <Input
                      value={newTime}
                      onChange={(ev) => setNewTime(ev.target.value)}
                      required
                      pattern="\d{2}:\d{2}"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Target</Label>
                    <Select
                      value={newTarget}
                      onValueChange={(v) =>
                        setNewTarget(v as 'all_active' | 'team' | 'custom')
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
                </div>
                {newTarget === 'team' ? (
                  <div className="space-y-2">
                    <Label>Tim kerja</Label>
                    <Select value={newTeamId} onValueChange={setNewTeamId}>
                      <SelectTrigger>
                        <SelectValue
                          placeholder={
                            teams.length === 0
                              ? 'Belum ada tim — buat di menu Tim Kerja'
                              : 'Pilih tim'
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
                  </div>
                ) : null}
                <div className="space-y-2">
                  <Label>Hari (timezone Asia/Makassar)</Label>
                  <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
                </div>
                <div className="space-y-2">
                  <Label>Template pesan</Label>
                  <Textarea
                    rows={6}
                    value={newTemplate}
                    onChange={(ev) => setNewTemplate(ev.target.value)}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Variabel: <code>{'{name}'}</code>, <code>{'{title}'}</code>,{' '}
                    <code>{'{maxpengingat}'}</code>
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

      <FilterBar
        onSubmit={() => {
          setPage(0)
          void remindersQuery.refetch()
        }}
        onReset={() => {
          setFilter('all')
          setPage(0)
        }}
        aria-label="Filter reminder"
      >
        <div className="space-y-2">
          <Label>Filter status</Label>
          <Select
            value={filter}
            onValueChange={(v) => setFilter(v as typeof filter)}
          >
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
          <RefreshButton onClick={() => void remindersQuery.refetch()} busy={busy} />
        </div>
      </FilterBar>
      {error && !sheetOpen ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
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
                  <RowActionDetail onClick={() => openReminder(r.id)} />
                  <RowActionDelete
                    onClick={() => setDeleteTarget(r)}
                    disabled={busy}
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
