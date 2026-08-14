import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  DataStatePanel,
  PageHeader,
  Card,
  CardContent,
} from '@bpsprovkaltara/design-system'
import { api } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'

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

export function AuditPage() {
  const [logs, setLogs] = useState<LogRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ logs?: LogRow[] }>('/api/v1/audit-logs')
      setLogs(res.logs ?? [])
    } catch (e) {
      setLogs([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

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
        action={<RefreshButton onClick={() => void load()} busy={busy} />}
      />
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={
              busy && logs.length === 0 ? 'loading' : error ? 'error' : 'ready'
            }
            title={error ?? 'Gagal memuat log'}
            onRetry={load}
          >
            <DataTable<LogRow>
              columns={columns}
              rows={logs}
              loading={busy}
              getRowKey={(l) => l.id}
            />
          </DataStatePanel>
        </CardContent>
      </Card>
    </div>
  )
}
