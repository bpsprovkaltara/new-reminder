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
import {
  useCreateHoliday,
  useDeleteHoliday,
  useHolidays,
} from '../queries'

type HolidayRow = { date: string; name: string; is_national: boolean }

export const Route = createFileRoute('/_authenticated/holidays')({
  staticData: { label: 'Hari Libur' },
  component: HolidaysPage,
})

const UPCOMING = 'upcoming'

/** Last year, this year and next year: holiday data rarely exists beyond that. */
function yearOptions() {
  const current = new Date().getFullYear()
  return [current - 1, current, current + 1].map(String)
}

export function HolidaysPage() {
  const [search, setSearch] = useState('')
  const [year, setYear] = useState(UPCOMING)
  const [type, setType] = useState('all')
  const [error, setError] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<HolidayRow | null>(null)
  const { toast } = useToast()
  const holidaysQuery = useHolidays<{
    holidays?: HolidayRow[]
    counts?: { national: number; manual: number }
  }>(year === UPCOMING ? undefined : year)
  const createHoliday = useCreateHoliday()
  const deleteHoliday = useDeleteHoliday(deleteTarget?.date ?? '')
  const rows = holidaysQuery.data?.holidays ?? []
  const counts = holidaysQuery.data?.counts ?? null
  const listBusy = holidaysQuery.isFetching
  const queryError = holidaysQuery.error?.message ?? null
  const sheetError = error
  const term = search.trim().toLowerCase()
  const hasFilters = term !== '' || year !== UPCOMING || type !== 'all'
  const filtered = rows.filter(
    (row) =>
      (type === 'all' || type === (row.is_national ? 'national' : 'manual')) &&
      (row.name.toLowerCase().includes(term) || row.date.includes(term)),
  )

  function resetFilters() {
    setSearch('')
    setYear(UPCOMING)
    setType('all')
  }

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setError(null)
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      await createHoliday.mutateAsync({
          date: date.trim(),
          name: name.trim(),
        })
      setDate('')
      setName('')
      setSheetOpen(false)
      toast({ title: 'Hari libur disimpan.' })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    try {
      await deleteHoliday.mutateAsync()
      setDeleteTarget(null)
      toast({ title: 'Hari libur dihapus.' })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const columns: DataTableColumn<HolidayRow>[] = useMemo(
    () => [
      {
        key: 'date',
        header: 'Tanggal',
        cell: (h) => h.date,
        className: 'whitespace-nowrap',
      },
      { key: 'name', header: 'Nama', cell: (h) => h.name },
      {
        key: 'type',
        header: 'Jenis',
        cell: (h) => (
          <StatusBadge variant={h.is_national ? 'pending' : 'approved'}>
            {h.is_national ? 'Nasional' : 'Manual'}
          </StatusBadge>
        ),
      },
    ],
    [],
  )

  const yearFilterOptions = [
    { value: UPCOMING, label: 'Mendatang' },
    ...yearOptions().map((value) => ({ value, label: value })),
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hari Libur"
        description={
          counts
            ? `Nasional ${counts.national} · Manual ${counts.manual}`
            : 'Kelola hari libur yang men-override reminder'
        }
        action={
          <FormSheet
            open={sheetOpen}
            onOpenChange={handleSheetOpenChange}
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah libur
              </Button>
            }
            title="Tambah hari libur"
            description="Libur manual men-override jadwal reminder pada tanggal tersebut."
            error={sheetError}
            busy={createHoliday.isPending}
            submitLabel="Simpan"
            onSubmit={(e) => void onCreate(e)}
          >
            <FormField id="holiday-date" label="Tanggal">
              <DatePicker
                id="holiday-date"
                date={isoDateToDate(date)}
                onChange={(value) =>
                  setDate(value ? dateToIsoDate(value) : '')
                }
                placeholder="Pilih tanggal"
              />
              <input
                className="sr-only"
                tabIndex={-1}
                value={date}
                required
                pattern="\d{4}-\d{2}-\d{2}"
                onChange={() => undefined}
                aria-hidden
              />
            </FormField>
            <FormField id="holiday-name" label="Nama">
              <Input
                id="holiday-name"
                value={name}
                onChange={(ev) => setName(ev.target.value)}
                required
              />
            </FormField>
          </FormSheet>
        }
      />

      <ListToolbar
        chips={
          <FilterChips
            label="Jenis hari libur"
            value={type}
            onChange={setType}
            options={[
              { value: 'all', label: 'Semua' },
              { value: 'national', label: 'Nasional' },
              { value: 'manual', label: 'Manual' },
            ]}
          />
        }
        search={{
          label: 'Cari nama atau tanggal',
          placeholder: 'Cari nama atau tanggal…',
          defaultValue: search,
          live: true,
          onSubmit: setSearch,
        }}
        onReset={hasFilters ? resetFilters : undefined}
        filters={
          <ToolbarSelect
            id="holidays-year"
            label="Tahun"
            value={year}
            onChange={setYear}
            options={yearFilterOptions}
          />
        }
        activeFilters={
          year === UPCOMING
            ? []
            : [
                {
                  key: 'holidays-year',
                  label: `Tahun: ${yearFilterOptions.find((o) => o.value === year)?.label ?? year}`,
                  onRemove: () => setYear(UPCOMING),
                },
              ]
        }
        actions={
          <RefreshButton
            onClick={() => void holidaysQuery.refetch()}
            busy={listBusy}
          />
        }
      />
      {(error ?? queryError) && !sheetOpen ? (
        <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
          {error ?? queryError}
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
            getRowKey={(h) => h.date}
            rowActions={(h) =>
              h.is_national ? null : (
                <RowActionDelete
                  onClick={() => setDeleteTarget(h)}
                  disabled={listBusy}
                  label="Hapus libur"
                />
              )
            }
          />
        </DataStatePanel>
      </DataTableCard>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Hapus hari libur?"
        description={
          deleteTarget ? (
            <>
              <strong>{deleteTarget.name}</strong> ({deleteTarget.date}) akan
              dihapus.
            </>
          ) : null
        }
        busy={deleteHoliday.isPending}
        showReason={false}
        onConfirm={confirmDelete}
        onCancel={() => (!deleteHoliday.isPending ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}
