import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { StatusBadge } from '@/components/ui/status-badge'
import { DashboardDatePicker } from '../components/DashboardDatePicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { deliveryStatusTone } from '../lib/status-tone'
import type { Delivery } from '@new-reminder/shared'
import {
  deliveryFilterReset,
  shouldAutoFetchDeliveryFilters,
} from '../lib/app-adapters'
import { useDeliveryPages, useReminders } from '../queries'

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Antrian',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  SKIPPED: 'Dilewati',
  EXPIRED: 'Kadaluarsa',
}

type DeliveryItem = Delivery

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

const deliveriesSearchSchema = z.object({
  status: z.coerce.string().optional(),
  date: z.coerce.string().optional(),
  reminderId: z.coerce.string().optional(),
  phone: z.coerce.string().optional(),
})

export const Route = createFileRoute('/_authenticated/deliveries')({
  validateSearch: deliveriesSearchSchema,
  staticData: { label: 'Riwayat Pengiriman' },
  component: DeliveriesPage,
})

export function DeliveriesPage() {
  const navigate = useNavigate()
  const { status, date, reminderId, phone: phoneParam } = Route.useSearch()
  const remindersQuery = useReminders()
  const reminderIds = (remindersQuery.data ?? []).map((r) => r.id)
  const [phone, setPhone] = useState(phoneParam ?? '')
  const [resetVersion, setResetVersion] = useState(0)
  const [queryString, setQueryString] = useState('take=50')
  const resetPending = useRef(false)
  const deliveriesQuery = useDeliveryPages<DeliveryItem>(queryString)
  const items =
    deliveriesQuery.data?.pages.flatMap((page) => page.items ?? []) ?? []
  const busy = deliveriesQuery.isFetching
  const error = deliveriesQuery.error?.message ?? null

  const filters = useRef({ date, status, reminderId, phone })
  filters.current = { date, status, reminderId, phone }

  const setSearch = (patch: Partial<z.infer<typeof deliveriesSearchSchema>>) =>
    void navigate({ to: '/deliveries', search: (prev) => ({ ...prev, ...patch }) })

  const applyFilters = useCallback(() => {
    const f = filters.current
    const qs = new URLSearchParams({ take: '50' })
    if (f.date) qs.set('date', f.date)
    if (f.status) qs.set('status', f.status)
    if (f.reminderId) qs.set('reminderId', f.reminderId)
    if (f.phone.trim()) qs.set('phone', f.phone.trim())
    setQueryString(qs.toString())
  }, [])

  const submitFilters = useCallback(() => {
    applyFilters()
    const f = filters.current
    void navigate({
      to: '/deliveries',
      search: {
        date: f.date || undefined,
        status: f.status || undefined,
        reminderId: f.reminderId || undefined,
        phone: f.phone.trim() || undefined,
      },
    })
  }, [applyFilters, navigate])

  useEffect(() => {
    if (!shouldAutoFetchDeliveryFilters(resetPending.current)) return
    applyFilters()
  }, [date, status, reminderId, applyFilters])

  useEffect(() => {
    if (resetVersion === 0) return
    resetPending.current = false
    applyFilters()
  }, [resetVersion, applyFilters])

  function resetFilters() {
    resetPending.current = true
    setPhone('')
    void navigate({ to: '/deliveries', search: {} })
    setResetVersion(deliveryFilterReset(resetVersion).resetVersion)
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
        onSubmit={submitFilters}
        onReset={resetFilters}
        aria-label="Filter pengiriman"
      >
        <div className="grid gap-3 md:grid-cols-3">
          <DashboardDatePicker
            label="Tanggal"
            value={date ?? ''}
            onChange={(v) => setSearch({ date: v || undefined })}
            disabled={busy}
          />
          <div className="space-y-2">
            <Label>Status</Label>
            <Select
              value={status || '__all'}
              onValueChange={(v) =>
                setSearch({ status: v === '__all' ? undefined : v })
              }
            >
              <SelectTrigger aria-label="Status">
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
              onValueChange={(v) =>
                setSearch({ reminderId: v === '__all' ? undefined : v })
              }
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
              aria-label="Nomor"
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
            onRetry={() => void deliveriesQuery.refetch()}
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
                  hasMore={deliveriesQuery.hasNextPage}
                  onLoadMore={() => void deliveriesQuery.fetchNextPage()}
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