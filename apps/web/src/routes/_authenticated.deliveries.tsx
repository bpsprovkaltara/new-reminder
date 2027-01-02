import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { DataTableCard } from '@/components/patterns/data-table-card'
import { ListToolbar } from '@/components/patterns/list-toolbar'
import type { ListToolbarActiveFilter } from '@/components/patterns/list-toolbar'
import { ToolbarSelect } from '../components/ToolbarSelect'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { StatusBadge } from '@/components/ui/status-badge'
import { FilterChips } from '../components/FilterChips'
import { DashboardDatePicker } from '../components/DashboardDatePicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { deliveryStatusTone } from '../lib/status-tone'
import type { Delivery } from '@new-reminder/shared'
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
    key: 'sender',
    header: 'Pengirim',
    cell: (it) => it.botName ?? it.botId ?? '—',
    className: 'whitespace-nowrap',
  },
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
  const { status, date, reminderId, phone } = Route.useSearch()
  const remindersQuery = useReminders()
  const reminderIds = (remindersQuery.data ?? []).map((r) => r.id)
  const query = new URLSearchParams({ take: '50' })
  if (date) query.set('date', date)
  if (status) query.set('status', status)
  if (reminderId) query.set('reminderId', reminderId)
  if (phone) query.set('phone', phone)
  const deliveriesQuery = useDeliveryPages<DeliveryItem>(query.toString())
  const items =
    deliveriesQuery.data?.pages.flatMap((page) => page.items ?? []) ?? []
  const busy = deliveriesQuery.isFetching
  const error = deliveriesQuery.error?.message ?? null

  const setSearch = (patch: Partial<z.infer<typeof deliveriesSearchSchema>>) =>
    void navigate({
      to: '/deliveries',
      search: (prev) => ({ ...prev, ...patch }),
    })

  const activeFilters: ListToolbarActiveFilter[] = []
  if (date) {
    activeFilters.push({
      key: 'date',
      label: `Tanggal: ${date}`,
      onRemove: () => setSearch({ date: undefined }),
    })
  }
  if (reminderId) {
    activeFilters.push({
      key: 'reminder',
      label: `Reminder: ${reminderId}`,
      onRemove: () => setSearch({ reminderId: undefined }),
    })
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
      <ListToolbar
        chips={
          <FilterChips
            label="Status pengiriman"
            value={status || 'all'}
            onChange={(v) => setSearch({ status: v === 'all' ? undefined : v })}
            options={[
              { value: 'all', label: 'Semua' },
              ...Object.entries(STATUS_LABEL).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
        }
        search={{
          // Tanpa `live`: API mencocokkan nomor lengkap, bukan sebagian.
          label: 'Cari nomor lengkap',
          placeholder: 'Nomor lengkap, mis. 6281234567890, lalu Enter',
          defaultValue: phone,
          onSubmit: (value) => setSearch({ phone: value || undefined }),
        }}
        filters={
          <>
            <DashboardDatePicker
              label="Tanggal"
              value={date ?? ''}
              onChange={(v) => setSearch({ date: v || undefined })}
              disabled={busy}
            />
            <ToolbarSelect
              id="deliveries-reminder"
              label="Reminder"
              value={reminderId || 'all'}
              onChange={(v) => setSearch({ reminderId: v === 'all' ? undefined : v })}
              options={[
                { value: 'all', label: 'Semua' },
                ...reminderIds.map((id) => ({ value: id, label: id })),
              ]}
            />
          </>
        }
        activeFilters={activeFilters}
        onReset={
          date || status || reminderId || phone
            ? () => void navigate({ to: '/deliveries', search: {} })
            : undefined
        }
      />
      <DataTableCard>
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
      </DataTableCard>
    </div>
  )
}
