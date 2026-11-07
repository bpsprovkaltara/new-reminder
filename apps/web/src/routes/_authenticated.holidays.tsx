import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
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

export function HolidaysPage() {
  const [error, setError] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<HolidayRow | null>(null)
  const { toast } = useToast()
  const holidaysQuery = useHolidays<{
    holidays?: HolidayRow[]
    counts?: { national: number; manual: number }
  }>()
  const createHoliday = useCreateHoliday()
  const deleteHoliday = useDeleteHoliday(deleteTarget?.date ?? '')
  const rows = holidaysQuery.data?.holidays ?? []
  const counts = holidaysQuery.data?.counts ?? null
  const busy = holidaysQuery.isFetching || createHoliday.isPending
  const queryError = holidaysQuery.error?.message ?? null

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
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah libur
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full sm:max-w-md">
              <SheetHeader>
                <SheetTitle>Tambah hari libur</SheetTitle>
              </SheetHeader>
              <form
                className="mt-4 space-y-4"
                onSubmit={(e) => void onCreate(e)}
              >
                {(error ?? queryError) && sheetOpen ? (
                  <p className="text-sm text-destructive">
                    {error ?? queryError}
                  </p>
                ) : null}
                <div className="space-y-2">
                  <Label>Tanggal (YYYY-MM-DD)</Label>
                  <Input
                    value={date}
                    onChange={(ev) => setDate(ev.target.value)}
                    required
                    pattern="\d{4}-\d{2}-\d{2}"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Nama</Label>
                  <Input
                    value={name}
                    onChange={(ev) => setName(ev.target.value)}
                    required
                  />
                </div>
                <Button type="submit" disabled={busy}>
                  Simpan
                </Button>
              </form>
            </SheetContent>
          </Sheet>
        }
      />

      <div className="flex justify-end">
        <RefreshButton
          onClick={() => void holidaysQuery.refetch()}
          busy={busy}
        />
      </div>
      {(error ?? queryError) && !sheetOpen ? (
        <p className="text-sm text-destructive">{error ?? queryError}</p>
      ) : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={busy && rows.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable
              columns={columns}
              rows={rows}
              loading={busy}
              getRowKey={(h) => h.date}
              rowActions={(h) =>
                h.is_national ? null : (
                  <RowActionDelete
                    onClick={() => setDeleteTarget(h)}
                    disabled={busy}
                    label="Hapus libur"
                  />
                )
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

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
