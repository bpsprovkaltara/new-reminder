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
import { FormSheet } from '@/components/form-sheet'
import { DatePicker } from '@/components/ui/date-picker'
import { dateToIsoDate, isoDateToDate } from '@/lib/form-date'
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
  if (status === 'cancelled') return 'destructive' as const
  return 'pending' as const
}

export const Route = createFileRoute('/_authenticated/leaves')({
  staticData: { label: 'Cuti' },
  component: LeavesPage,
})

export function LeavesPage() {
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
  const busy = leavesQuery.isFetching || createLeave.isPending
  const error = formError ?? leavesQuery.error?.message ?? createLeave.error?.message ?? null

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
      toast({ title: 'Cuti ditambahkan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return
    try {
      await cancelLeave.mutateAsync()
      setCancelTarget(null)
      toast({ title: 'Cuti dibatalkan.' })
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
        cell: (l) => `${l.startDate} → ${l.endDate}`,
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
          <FormSheet
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah cuti
              </Button>
            }
            title="Tambah cuti"
            error={error && sheetOpen ? error : null}
            busy={busy}
            submitLabel="Simpan"
            onSubmit={(e) => void onCreate(e)}
          >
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
                <DatePicker
                  date={isoDateToDate(startDate)}
                  onChange={(value) => setStartDate(value ? dateToIsoDate(value) : '')}
                  placeholder="Pilih tanggal"
                />
                <input
                  className="sr-only"
                  tabIndex={-1}
                  value={startDate}
                  required
                  pattern="\d{4}-\d{2}-\d{2}"
                  onChange={() => undefined}
                />
              </div>
              <div className="space-y-2">
                <Label>Selesai</Label>
                <DatePicker
                  date={isoDateToDate(endDate)}
                  onChange={(value) => setEndDate(value ? dateToIsoDate(value) : '')}
                  placeholder="Pilih tanggal"
                />
                <input
                  className="sr-only"
                  tabIndex={-1}
                  value={endDate}
                  required
                  pattern="\d{4}-\d{2}-\d{2}"
                  onChange={() => undefined}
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
          </FormSheet>
        }
      />

      <div className="flex justify-end">
          <RefreshButton
            onClick={() => void leavesQuery.refetch()}
            busy={busy}
          />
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
