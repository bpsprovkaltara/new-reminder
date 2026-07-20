import {
  
  useCallback,
  useEffect,
  useMemo,
  useState
} from 'react'
import type {FormEvent} from 'react';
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
import { DataTable  } from '../components/data-table'
import type {DataTableColumn} from '../components/data-table';
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'

type LeaveRow = {
  id: number
  phone: string
  start_date: string
  end_date: string
  reason: string
  status: string
}

function leaveTone(status: string) {
  if (status === 'approved') return 'approved' as const
  if (status === 'cancelled') return 'destructive' as const
  return 'pending' as const
}

export function LeavesPage() {
  const [rows, setRows] = useState<LeaveRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [phone, setPhone] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reason, setReason] = useState('Cuti')
  const [cancelTarget, setCancelTarget] = useState<LeaveRow | null>(null)
  const [cancelBusy, setCancelBusy] = useState(false)
  const { toast } = useToast()

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ leaves: LeaveRow[] }>('/api/v1/leaves?take=100')
      setRows(res.leaves)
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
      await api('/api/v1/leaves', {
        method: 'POST',
        body: JSON.stringify({
          phone: phone.trim(),
          startDate: startDate.trim(),
          endDate: endDate.trim(),
          reason: reason.trim() || 'Cuti',
        }),
      })
      setPhone('')
      setStartDate('')
      setEndDate('')
      setReason('Cuti')
      setSheetOpen(false)
      toast({ title: 'Cuti ditambahkan.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return
    setCancelBusy(true)
    try {
      await api(`/api/v1/leaves/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: '{}',
      })
      setCancelTarget(null)
      toast({ title: 'Cuti dibatalkan.' })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setCancelBusy(false)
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
        cell: (l) => `${l.start_date} → ${l.end_date}`,
        className: 'whitespace-nowrap',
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

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cuti"
        description="Kelola cuti pegawai yang men-skip reminder otomatis"
        action={
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah cuti
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full sm:max-w-md">
              <SheetHeader>
                <SheetTitle>Tambah cuti</SheetTitle>
              </SheetHeader>
              <form
                className="mt-4 space-y-4"
                onSubmit={(e) => void onCreate(e)}
              >
                {error && sheetOpen ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : null}
                <div className="space-y-2">
                  <Label>Nomor WhatsApp</Label>
                  <Input
                    type="tel"
                    value={phone}
                    onChange={(ev) => setPhone(ev.target.value)}
                    required
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Mulai</Label>
                    <Input
                      value={startDate}
                      onChange={(ev) => setStartDate(ev.target.value)}
                      required
                      pattern="\d{4}-\d{2}-\d{2}"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Selesai</Label>
                    <Input
                      value={endDate}
                      onChange={(ev) => setEndDate(ev.target.value)}
                      required
                      pattern="\d{4}-\d{2}-\d{2}"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Alasan</Label>
                  <Input
                    value={reason}
                    onChange={(ev) => setReason(ev.target.value)}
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
              getRowKey={(l) => String(l.id)}
              rowActions={(l) =>
                l.status === 'cancelled' ? null : (
                  <RowActionDelete
                    onClick={() => setCancelTarget(l)}
                    disabled={busy}
                    label="Batalkan cuti"
                  />
                )
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Batalkan cuti?"
        description={
          cancelTarget ? (
            <>
              Cuti <strong className="font-mono">{cancelTarget.phone}</strong> (
              {cancelTarget.start_date} → {cancelTarget.end_date}) akan
              dibatalkan.
            </>
          ) : null
        }
        confirmLabel="Batalkan"
        busy={cancelBusy}
        showReason={false}
        onConfirm={confirmCancel}
        onCancel={() => (!cancelBusy ? setCancelTarget(null) : undefined)}
      />
    </div>
  )
}
