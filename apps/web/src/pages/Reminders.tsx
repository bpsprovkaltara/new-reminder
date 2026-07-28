import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  DataStatePanel,
  FilterBar,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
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
  TablePagination,
  useToast,
} from '@bpsprovkaltara/design-system'
import { Plus } from 'lucide-react'
import { api, parseDaysJson } from '../api'
import { DayOfWeekPicker, DAY_LABELS } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete, RowActionDetail } from '../components/row-actions'
import { activeTone } from '../lib/status-tone'

const PAGE_SIZE = 10

export type ReminderRow = {
  id: string
  title: string
  time: string
  days: string
  messageTemplate: string
  target: string
  teamId?: string | null
  maxFollowups: number
  isActive: boolean
  participantCount?: number
}

type TeamOption = { id: string; name: string }

export function RemindersPage({
  onOpenReminder,
}: {
  onOpenReminder: (id: string) => void
}) {
  const [rows, setRows] = useState<ReminderRow[]>([])
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all')
  const [page, setPage] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ReminderRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const { toast } = useToast()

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
  const [teams, setTeams] = useState<TeamOption[]>([])
  const [dayBits, setDayBits] = useState<number[]>([1, 2, 3, 4, 5])

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ reminders: ReminderRow[] }>('/api/v1/reminders')
      setRows(res.reminders)
    } catch (e) {
      setRows([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void (async () => {
      try {
        const res = await api<{ teams: TeamOption[] }>('/api/v1/teams')
        setTeams(res.teams)
      } catch {
        setTeams([])
      }
    })()
  }, [])

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    const createdId = newId.trim()
    if (newTarget === 'team' && !newTeamId) {
      setError('Pilih tim terlebih dahulu')
      return
    }
    setBusy(true)
    setError(null)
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
      })
      setNewId('')
      setNewTitle('')
      setSheetOpen(false)
      toast({ title: 'Reminder dibuat.' })
      await load()
      onOpenReminder(createdId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleteBusy(true)
    setError(null)
    try {
      const res = await api<{ softDeleted?: boolean }>(
        `/api/v1/reminders/${encodeURIComponent(deleteTarget.id)}`,
        { method: 'DELETE' },
      )
      setDeleteTarget(null)
      toast({
        title: res.softDeleted
          ? 'Reminder dinonaktifkan (punya riwayat pengiriman).'
          : 'Reminder dihapus.',
      })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleteBusy(false)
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
            onClick={() => onOpenReminder(r.id)}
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
    [onOpenReminder],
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
          void load()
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
          <RefreshButton onClick={() => void load()} busy={busy} />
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
                  <RowActionDetail onClick={() => onOpenReminder(r.id)} />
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
        busy={deleteBusy}
        showReason={false}
        onConfirm={confirmDelete}
        onCancel={() => (!deleteBusy ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}
