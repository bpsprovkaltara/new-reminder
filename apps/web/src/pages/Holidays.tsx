import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  DataStatePanel,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  StatusBadge,
  useToast,
} from '@bpsprovkaltara/design-system'
import { Plus } from 'lucide-react'
import { api } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'

type HolidayRow = { date: string; name: string; is_national: boolean }

export function HolidaysPage() {
  const [rows, setRows] = useState<HolidayRow[]>([])
  const [counts, setCounts] = useState<{
    national: number
    manual: number
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<HolidayRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const { toast } = useToast()

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{
        holidays?: HolidayRow[]
        counts?: { national: number; manual: number }
      }>('/api/v1/holidays?limit=60')
      setRows(res.holidays ?? [])
      setCounts(res.counts ?? null)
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

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/v1/holidays', {
        method: 'POST',
        body: JSON.stringify({
          date: date.trim(),
          name: name.trim(),
          isNational: false,
        }),
      })
      setDate('')
      setName('')
      setSheetOpen(false)
      toast({ title: 'Hari libur disimpan.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleteBusy(true)
    try {
      await api(`/api/v1/holidays/${encodeURIComponent(deleteTarget.date)}`, {
        method: 'DELETE',
      })
      setDeleteTarget(null)
      toast({ title: 'Hari libur dihapus.' })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setDeleteBusy(false)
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
                {error && sheetOpen ? (
                  <p className="text-sm text-destructive">{error}</p>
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
        <RefreshButton onClick={() => void load()} busy={busy} />
      </div>
      {error && !sheetOpen ? (
        <p className="text-sm text-destructive">{error}</p>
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
        busy={deleteBusy}
        showReason={false}
        onConfirm={confirmDelete}
        onCancel={() => (!deleteBusy ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}
