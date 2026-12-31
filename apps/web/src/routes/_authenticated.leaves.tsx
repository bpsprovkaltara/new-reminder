import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { DataTableCard } from '@/components/patterns/data-table-card'
import { ListToolbar } from '@/components/patterns/list-toolbar'
import { ToolbarSelect } from '../components/ToolbarSelect'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import { FormSheet } from '@/components/form-sheet'
import { DatePicker } from '@/components/ui/date-picker'
import { FilterChips } from '@/components/FilterChips'
import { FormField } from '@/components/ui/form-field'
import { dateToIsoDate, isoDateToDate } from '@/lib/form-date'
import { fadeIn } from '@/lib/motion'
import { StatusBadge } from '@/components/ui/status-badge'
import { useToast } from '@/hooks/use-toast'
import { Plus } from 'lucide-react'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import type { Leave } from '@new-reminder/shared'
import { useCancelLeave, useCreateLeave, useLeaves } from '../queries'

type LeaveRow = Leave

function leaveTone(status: string) {
  if (status === 'approved') return 'approved' as const
  if (status === 'cancelled' || status === 'rejected') return 'destructive' as const
  return 'pending' as const
}

function sourceLabel(source: LeaveRow['source']) {
  if (source === 'self_service') return 'Mandiri (#cuti)'
  if (source === 'menara_sync') return 'Menara'
  return 'Admin'
}

function sourceTone(source: LeaveRow['source']) {
  if (source === 'menara_sync') return 'approved' as const
  if (source === 'self_service') return 'pending' as const
  return 'draft' as const
}

export const Route = createFileRoute('/_authenticated/leaves')({
  staticData: { label: 'Cuti' },
  component: LeavesPage,
})

export function LeavesPage() {
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('all')
  const [status, setStatus] = useState('all')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [phone, setPhone] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('Cuti')
  const [cancelTarget, setCancelTarget] = useState<LeaveRow | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const { toast } = useToast()
  const leavesQuery = useLeaves<LeaveRow>()
  const createLeave = useCreateLeave()
  const cancelLeave = useCancelLeave(cancelTarget?.id ?? '')
  const rows = leavesQuery.data ?? []
  const listBusy = leavesQuery.isFetching
  const listError = leavesQuery.error?.message ?? null
  const sheetError = formError ?? createLeave.error?.message ?? null
  const term = search.trim().toLowerCase()
  const hasFilters = term !== '' || source !== 'all' || status !== 'all'
  const filtered = rows.filter(
    (row) =>
      (source === 'all' || row.source === source) &&
      (status === 'all' || row.status === status) &&
      (row.phone.includes(term) || row.reason.toLowerCase().includes(term)),
  )

  function resetFilters() {
    setSearch('')
    setSource('all')
    setStatus('all')
  }

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setFormError(null)
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    try {
      await createLeave.mutateAsync({
          phone: phone.trim(),
          startDate: startDate.trim(),
          endDate: endDate.trim(),
          reason: reason.trim() || 'Cuti',
      })
      setPhone('')
      setStartDate('')
      setEndDate('')
      setReason('Cuti')
      setSheetOpen(false)
      toast({ title: 'Mute window ditambahkan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return
    try {
      await cancelLeave.mutateAsync()
      setCancelTarget(null)
      toast({ title: 'Mute window dibatalkan.' })
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e))
    }
  }

  const columns: DataTableColumn<LeaveRow>[] = useMemo(
    () => [
      {
        key: 'phone',
        header: 'Nomor',
        cell: (l) => l.phone,
        className: 'font-mono text-xs',
      },
      {
        key: 'range',
        header: 'Periode',
        cell: (l) =>
          l.endDate === '9999-12-31'
            ? `${l.startDate} → Menara AKTIF`
            : `${l.startDate} → ${l.endDate}`,
        className: 'whitespace-nowrap',
      },
      {
        key: 'source',
        header: 'Sumber',
        cell: (l) => (
          <StatusBadge variant={sourceTone(l.source)}>
            {sourceLabel(l.source)}
          </StatusBadge>
        ),
      },
      { key: 'reason', header: 'Alasan', cell: (l) => l.reason },
      {
        key: 'status',
        header: 'Status',
        cell: (l) => (
          <StatusBadge variant={leaveTone(l.status)}>{l.status}</StatusBadge>
        ),
      },
    ],
    [],
  )

  const sourceOptions = [
    { value: 'all', label: 'Semua sumber' },
    { value: 'self_service', label: sourceLabel('self_service') },
    { value: 'menara_sync', label: sourceLabel('menara_sync') },
    { value: 'admin', label: sourceLabel('admin') },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cuti & Mute Window"
        description="Kelola mute window pegawai (mandiri via #cuti, sinkronisasi Menara, atau admin) yang men-skip reminder otomatis"
        action={
          <FormSheet
            open={sheetOpen}
            onOpenChange={handleSheetOpenChange}
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah mute
              </Button>
            }
            title="Tambah mute window"
            description="Selama periode mute window, reminder otomatis tidak dikirim ke nomor ini dan follow-up aktif dihentikan."
            error={sheetError}
            busy={createLeave.isPending}
            submitLabel="Simpan"
            onSubmit={(e) => void onCreate(e)}
          >
            <FormField id="leave-phone" label="Nomor WhatsApp">
              <Input
                id="leave-phone"
                type="tel"
                value={phone}
                onChange={(ev) => setPhone(ev.target.value)}
                required
                autoComplete="tel"
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="leave-start" label="Mulai">
                <DatePicker
                  id="leave-start"
                  date={isoDateToDate(startDate)}
                  onChange={(value) =>
                    setStartDate(value ? dateToIsoDate(value) : '')
                  }
                  placeholder="Pilih tanggal"
                />
                <input
                  className="sr-only"
                  tabIndex={-1}
                  value={startDate}
                  required
                  pattern="\d{4}-\d{2}-\d{2}"
                  onChange={() => undefined}
                  aria-hidden
                />
              </FormField>
              <FormField id="leave-end" label="Selesai">
                <DatePicker
                  id="leave-end"
                  date={isoDateToDate(endDate)}
                  onChange={(value) =>
                    setEndDate(value ? dateToIsoDate(value) : '')
                  }
                  placeholder="Pilih tanggal"
                />
                <input
                  className="sr-only"
                  tabIndex={-1}
                  value={endDate}
                  required
                  pattern="\d{4}-\d{2}-\d{2}"
                  onChange={() => undefined}
                  aria-hidden
                />
              </FormField>
            </div>
            <FormField id="leave-reason" label="Alasan">
              <Input
                id="leave-reason"
                value={reason}
                onChange={(ev) => setReason(ev.target.value)}
              />
            </FormField>
          </FormSheet>
        }
      />

      <ListToolbar
        chips={
          <FilterChips
            label="Status cuti"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Semua' },
              { value: 'approved', label: 'Disetujui' },
              { value: 'pending', label: 'Menunggu' },
              { value: 'cancelled', label: 'Dibatalkan' },
              { value: 'rejected', label: 'Ditolak' },
            ]}
          />
        }
        search={{
          label: 'Cari nomor atau alasan',
          placeholder: 'Cari nomor atau alasan…',
          defaultValue: search,
          live: true,
          onSubmit: setSearch,
        }}
        onReset={hasFilters ? resetFilters : undefined}
        filters={
          <ToolbarSelect
            id="leaves-source"
            label="Sumber"
            value={source}
            onChange={setSource}
            options={sourceOptions}
          />
        }
        activeFilters={
          source === 'all'
            ? []
            : [
                {
                  key: 'leaves-source',
                  label: `Sumber: ${sourceOptions.find((o) => o.value === source)?.label ?? source}`,
                  onRemove: () => setSource('all'),
                },
              ]
        }
        actions={
          <RefreshButton
            onClick={() => void leavesQuery.refetch()}
            busy={listBusy}
          />
        }
      />
      {listError && !sheetOpen ? (
        <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
          {listError}
        </p>
      ) : null}

      <DataTableCard>
        <DataStatePanel
          state={listBusy && rows.length === 0 ? 'loading' : 'ready'}
          title=""
        >
          <DataTable
            columns={columns}
            rows={filtered}
            loading={listBusy}
            getRowKey={(l) => String(l.id)}
            rowActions={(l) =>
              l.status === 'cancelled' ? null : (
                <RowActionDelete
                  onClick={() => setCancelTarget(l)}
                  disabled={listBusy}
                  label="Batalkan cuti"
                />
              )
            }
          />
        </DataStatePanel>
      </DataTableCard>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Batalkan cuti?"
        description={
          cancelTarget ? (
            <>
              Cuti <strong className="font-mono">{cancelTarget.phone}</strong> (
              {cancelTarget.startDate} → {cancelTarget.endDate}) akan
              dibatalkan.
            </>
          ) : null
        }
        confirmLabel="Batalkan"
        busy={cancelLeave.isPending}
        showReason={false}
        onConfirm={confirmCancel}
        onCancel={() => (!cancelLeave.isPending ? setCancelTarget(null) : undefined)}
      />
    </div>
  )
}
