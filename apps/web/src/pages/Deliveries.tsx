import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DataStatePanel,
  FilterBar,
  PageHeader,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  StatusBadge,
} from '@bpsprovkaltara/design-system'
import { api } from '../api'
import { DashboardDatePicker } from '../components/DashboardDatePicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { deliveryStatusTone } from '../lib/status-tone'
import {
  deliveryFilterReset,
  shouldAutoFetchDeliveryFilters,
} from '../lib/app-adapters'

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Antrian',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  SKIPPED: 'Dilewati',
  EXPIRED: 'Kadaluarsa',
}

type DeliveryItem = {
  id: string
  phone: string
  date: string
  reminderId: string
  kind: string
  followupSeq: number | null
  slotTime: string
  status: string
  sentAt: string | null
  createdAt: string
}

const DELIVERY_COLUMNS: DataTableColumn<DeliveryItem>[] = [
  {
    key: 'date',
    header: 'Tanggal',
    cell: (it) => it.date,
    className: 'whitespace-nowrap',
  },
  {
    key: 'status',
    header: 'Status',
    cell: (it) => (
      <StatusBadge variant={deliveryStatusTone(it.status)}>
        {STATUS_LABEL[it.status] ?? it.status}
      </StatusBadge>
    ),
  },
  {
    key: 'phone',
    header: 'Nomor',
    cell: (it) => it.phone,
    className: 'font-mono text-xs',
  },
  { key: 'reminder', header: 'Reminder', cell: (it) => it.reminderId },
  {
    key: 'slot',
    header: 'Slot',
    cell: (it) => it.slotTime,
    className: 'whitespace-nowrap',
  },
  {
    key: 'createdAt',
    header: 'Dibuat',
    cell: (it) => new Date(it.createdAt).toLocaleString('id-ID'),
    className: 'whitespace-nowrap',
  },
]

export function DeliveriesPage({
  reminderIds,
  initialStatus = '',
}: {
  reminderIds: string[]
  initialStatus?: string
}) {
  const [date, setDate] = useState('')
  const [status, setStatus] = useState(initialStatus)
  const [reminderId, setReminderId] = useState('')
  const [phone, setPhone] = useState('')
  const [items, setItems] = useState<DeliveryItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [resetVersion, setResetVersion] = useState(0)
  const resetPending = useRef(false)

  const filters = useRef({ date, status, reminderId, phone })
  filters.current = { date, status, reminderId, phone }

  const fetchPage = useCallback(
    async (cursor: string | null, append: boolean) => {
      const f = filters.current
      setBusy(true)
      setError(null)
      try {
        const qs = new URLSearchParams({ take: '50' })
        if (f.date) qs.set('date', f.date)
        if (f.status) qs.set('status', f.status)
        if (f.reminderId) qs.set('reminderId', f.reminderId)
        if (f.phone.trim()) qs.set('phone', f.phone.trim())
        if (cursor) qs.set('cursor', cursor)
        const res = await api<{
          items: DeliveryItem[]
          nextCursor: string | null
        }>(`/api/v1/deliveries?${qs}`)
        setItems((prev) => (append ? [...prev, ...res.items] : res.items))
        setNextCursor(res.nextCursor)
      } catch (e) {
        if (!append) setItems([])
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (!shouldAutoFetchDeliveryFilters(resetPending.current)) return
    void fetchPage(null, false)
  }, [date, status, reminderId, fetchPage])

  useEffect(() => {
    if (resetVersion === 0) return
    resetPending.current = false
    void fetchPage(null, false)
  }, [resetVersion, fetchPage])

  function resetFilters() {
    resetPending.current = true
    const reset = deliveryFilterReset(resetVersion)
    setDate(reset.date)
    setStatus(reset.status)
    setReminderId(reset.reminderId)
    setPhone(reset.phone)
    setResetVersion(reset.resetVersion)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Riwayat Pengiriman"
        description={
          items.length > 0
            ? `${items.length} catatan`
            : 'Log pengiriman WhatsApp'
        }
      />
      <FilterBar
        onSubmit={() => void fetchPage(null, false)}
        onReset={resetFilters}
        aria-label="Filter pengiriman"
      >
        <div className="grid gap-3 md:grid-cols-3">
          <DashboardDatePicker
            label="Tanggal"
            value={date}
            onChange={setDate}
            disabled={busy}
          />
          <div className="space-y-2">
            <Label>Status</Label>
            <Select
              value={status || '__all'}
              onValueChange={(v) => setStatus(v === '__all' ? '' : v)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">Semua</SelectItem>
                <SelectItem value="QUEUED">Antrian</SelectItem>
                <SelectItem value="SENT">Terkirim</SelectItem>
                <SelectItem value="FAILED">Gagal</SelectItem>
                <SelectItem value="SKIPPED">Dilewati</SelectItem>
                <SelectItem value="EXPIRED">Kadaluarsa</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Reminder</Label>
            <Select
              value={reminderId || '__all'}
              onValueChange={(v) => setReminderId(v === '__all' ? '' : v)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">Semua</SelectItem>
                {reminderIds.map((id) => (
                  <SelectItem key={id} value={id}>
                    {id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <div className="space-y-2">
            <Label>Nomor</Label>
            <Input
              type="tel"
              inputMode="numeric"
              value={phone}
              onChange={(ev) => setPhone(ev.target.value)}
            />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={busy}>
              Terapkan
            </Button>
          </div>
        </div>
      </FilterBar>
      <Separator />
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={
              busy && items.length === 0 ? 'loading' : error ? 'error' : 'ready'
            }
            title={error ?? ''}
            onRetry={() => void fetchPage(null, false)}
          >
            <DataTable<DeliveryItem>
              columns={DELIVERY_COLUMNS}
              rows={items}
              loading={busy}
              getRowKey={(it) => it.id}
              footer={
                <IncrementalTablePager
                  mode="cursor"
                  busy={busy}
                  hasMore={Boolean(nextCursor)}
                  onLoadMore={() => void fetchPage(nextCursor, true)}
                  showingCount={items.length}
                />
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>
    </div>
  )
}
