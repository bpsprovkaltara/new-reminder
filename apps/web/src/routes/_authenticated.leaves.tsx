import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import { FormSheet } from '@/components/form-sheet'
import { DatePicker } from '@/components/ui/date-picker'
import { FormField } from '@/components/ui/form-field'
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
  const listBusy = leavesQuery.isFetching
  const listError = leavesQuery.error?.message ?? null
  const sheetError = formError ?? createLeave.error?.message ?? null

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
            onOpenChange={handleSheetOpenChange}
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Tambah cuti
              </Button>
            }
            title="Tambah cuti"
            description="Selama periode cuti, reminder otomatis tidak dikirim ke nomor ini."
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

      <div className="flex justify-end">
        <RefreshButton
          onClick={() => void leavesQuery.refetch()}
          busy={listBusy}
        />
      </div>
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
            <DataTable
              columns={columns}
              rows={rows}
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
