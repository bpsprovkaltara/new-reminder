import { createFileRoute, redirect } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { Card, CardContent } from '@/components/ui/card'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { useAuditLogs } from '../queries'

type LogRow = {
  id: string
  actorAdminId: string | null
  actorApiKeyId: string | null
  action: string
  targetType: string
  targetId: string | null
  metadata: unknown
  createdAt: string
}

export const Route = createFileRoute('/_authenticated/audit')({
  staticData: { label: 'Audit Log' },
  beforeLoad: ({ context }) => {
    if (context.me.kind !== 'admin') throw redirect({ to: '/dashboard' })
  },
  component: AuditPage,
})

export function AuditPage() {
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState('all')
  const logsQuery = useAuditLogs<LogRow>()
  const logs = logsQuery.data ?? []
  const error = logsQuery.error?.message ?? null
  const term = search.trim().toLowerCase()
  const hasFilters = term !== '' || target !== 'all'
  const targets = [...new Set(logs.map((log) => log.targetType))].sort()
  const filtered = logs.filter(
    (log) =>
      (target === 'all' || log.targetType === target) &&
      (log.action.toLowerCase().includes(term) ||
        log.targetId?.toLowerCase().includes(term)),
  )

  function resetFilters() {
    setSearch('')
    setTarget('all')
  }

  const columns: DataTableColumn<LogRow>[] = useMemo(
    () => [
      {
        key: 'createdAt',
        header: 'Waktu',
        cell: (l) => new Date(l.createdAt).toLocaleString('id-ID'),
        className: 'whitespace-nowrap',
      },
      { key: 'action', header: 'Aksi', cell: (l) => l.action },
      { key: 'targetType', header: 'Target', cell: (l) => l.targetType },
      { key: 'targetId', header: 'ID target', cell: (l) => l.targetId ?? '—' },
    ],
    [],
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Log"
        description={
          logs.length > 0 ? `${logs.length} entri` : 'Log perubahan sistem'
        }
      />
      <FilterBar
        variant="surface"
        aria-label="Filter audit"
        columns={2}
        onReset={hasFilters ? resetFilters : undefined}
        filters={[
          {
            type: 'search',
            id: 'audit-search',
            label: 'Cari aksi atau ID target',
            value: search,
            onChange: setSearch,
          },
          {
            type: 'select',
            id: 'audit-target',
            label: 'Target',
            value: target,
            onChange: setTarget,
            options: [
              { value: 'all', label: 'Semua target' },
              ...targets.map((value) => ({ value, label: value })),
            ],
          },
        ]}
      >
        <div className="flex justify-end">
          <RefreshButton
            onClick={() => void logsQuery.refetch()}
            busy={logsQuery.isFetching}
          />
        </div>
      </FilterBar>
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={
              logsQuery.isFetching && logs.length === 0
                ? 'loading'
                : error
                  ? 'error'
                  : 'ready'
            }
            title={error ?? 'Gagal memuat log'}
            onRetry={() => void logsQuery.refetch()}
          >
            <DataTable<LogRow>
              columns={columns}
              rows={filtered}
              loading={logsQuery.isFetching}
              getRowKey={(l) => l.id}
            />
          </DataStatePanel>
        </CardContent>
      </Card>
    </div>
  )
}
