import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DataStatePanel,
  KpiCard,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  CardHeader,
  CardTitle,
  EmptyState,
  StatusBadge,
} from '@bpsprovkaltara/design-system'
import {
  Activity,
  Ban,
  Layers,
  Percent,
  Send,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { api, fetchWaQr } from '../api'
import type { WaQrData } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import { deliveryStatusTone } from '../lib/status-tone'

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Antrian',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  SKIPPED: 'Dilewati',
  EXPIRED: 'Kadaluarsa',
}

type ReachOutBlock = { phone: string; ttlMs: number; expiresAt: string | null }

type OverviewData = {
  date: string
  stats: {
    totalUsers: number
    activeUsers: number
    onLeaveToday: number
    completionSummary: Array<{
      reminderId: string
      title: string
      count: number
    }>
  }
  activeReminders: Array<{
    id: string
    title: string
    time: string
    target: string
  }>
  inactiveReminderCount: number
  totalReminders: number
  deliveryCounts: Record<string, number>
  recentFailures: Array<{
    id: string
    phone: string
    reminderId: string
    status: string
    lastError: string | null
    skipReason: string | null
    updatedAt: string
  }>
  ops?: {
    reachoutBlockedCount: number
    reachoutRestrictedToday: number
    outboundQueueDepth: number
    queueCounts: {
      waiting: number
      active: number
      delayed: number
      failed: number
    }
  }
}

function formatTtl(ttlMs: number): string {
  if (ttlMs <= 0) return '—'
  const mins = Math.ceil(ttlMs / 60_000)
  if (mins < 60) return `${mins} mnt`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  return rem ? `${hours} jam ${rem} mnt` : `${hours} jam`
}

function normalizeOverviewData(value: unknown): OverviewData {
  const raw = (value ?? {}) as Partial<OverviewData> & {
    stats?: Partial<OverviewData['stats']>
  }
  return {
    date: raw.date ?? '',
    stats: {
      totalUsers: raw.stats?.totalUsers ?? 0,
      activeUsers: raw.stats?.activeUsers ?? 0,
      onLeaveToday: raw.stats?.onLeaveToday ?? 0,
      completionSummary: raw.stats?.completionSummary ?? [],
    },
    activeReminders: raw.activeReminders ?? [],
    inactiveReminderCount: raw.inactiveReminderCount ?? 0,
    totalReminders: raw.totalReminders ?? 0,
    deliveryCounts: raw.deliveryCounts ?? {},
    recentFailures: raw.recentFailures ?? [],
    ops: raw.ops,
  }
}

export function OverviewPage({
  onOpenReminder,
  onOpenDeliveries,
}: {
  onOpenReminder: (id: string) => void
  onOpenDeliveries?: () => void
}) {
  const [data, setData] = useState<OverviewData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await api<unknown>('/api/v1/overview')
      setData(normalizeOverviewData(response))
    } catch (e) {
      setData(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (error) return <p className="text-sm text-destructive">{error}</p>
  if (!data) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Ringkasan"
          description="Ikhtisar operasional hari ini"
        />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <DataStatePanel state="loading" title="">
            {null}
          </DataStatePanel>
          <DataStatePanel state="loading" title="">
            {null}
          </DataStatePanel>
          <DataStatePanel state="loading" title="">
            {null}
          </DataStatePanel>
        </div>
      </div>
    )
  }

  const statuses = ['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED']
  const ops = data.ops
  const completedToday = data.stats.completionSummary.reduce(
    (acc, row) => acc + row.count,
    0,
  )
  const sentToday = data.deliveryCounts.SENT
  const completionRatePct =
    sentToday > 0 ? Math.round((completedToday / sentToday) * 1000) / 10 : null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Ringkasan"
        description={`Tanggal operasi: ${data.date}`}
        action={<RefreshButton onClick={() => void load()} busy={busy} />}
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard
          title="Pengguna Aktif"
          value={String(data.stats.activeUsers)}
          helper={`Total ${data.stats.totalUsers} • Cuti hari ini: ${data.stats.onLeaveToday}`}
          icon={<Users className="h-4 w-4" />}
        />
        <KpiCard
          title="Reminder Aktif"
          value={String(data.activeReminders.length)}
          helper={`Nonaktif ${data.inactiveReminderCount} • Total ${data.totalReminders} definisi`}
          icon={<Activity className="h-4 w-4" />}
        />
        <KpiCard
          title="Delivery SENT"
          value={String(sentToday)}
          helper="Pesan terkirim hari ini"
          icon={<Send className="h-4 w-4" />}
        />
        <KpiCard
          title="Completion Rate"
          value={completionRatePct == null ? '—' : `${completionRatePct}%`}
          helper={`${completedToday} konfirmasi / ${sentToday} terkirim`}
          icon={<Percent className="h-4 w-4" />}
        />
        <KpiCard
          title="Antrian Outbound"
          value={String(ops?.outboundQueueDepth ?? 0)}
          helper={
            ops
              ? `waiting ${ops.queueCounts.waiting} · active ${ops.queueCounts.active} · delayed ${ops.queueCounts.delayed}`
              : 'Memuat…'
          }
          icon={<Layers className="h-4 w-4" />}
        />
      </div>

      <WaConnectionCard />
      <ReachOutOpsCard
        restrictedToday={ops?.reachoutRestrictedToday ?? 0}
        onOpenDeliveries={onOpenDeliveries}
        onChanged={() => void load()}
      />

      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Status Pengiriman Hari Ini
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <DataTable<string>
            dense
            columns={statusColumns(data.deliveryCounts)}
            rows={statuses}
            getRowKey={(s) => s}
          />
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Konfirmasi Hadir Hari Ini
            {completionRatePct != null ? (
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                · rate {completionRatePct}%
              </span>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <DataTable
            dense
            columns={completionColumns}
            rows={data.stats.completionSummary}
            getRowKey={(r) => r.reminderId}
            empty={<EmptyState title="Belum ada data." />}
          />
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Reminder Aktif</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <DataTable
            dense
            columns={activeReminderColumns(onOpenReminder)}
            rows={data.activeReminders}
            getRowKey={(r) => r.id}
            empty={<EmptyState title="Belum ada data." />}
          />
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Kegagalan / Skip Terbaru</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <DataTable
            dense
            columns={failureColumns}
            rows={data.recentFailures}
            getRowKey={(f) => f.id}
            empty={<EmptyState title="Belum ada data." />}
          />
        </CardContent>
      </Card>
    </div>
  )
}

function ReachOutOpsCard({
  restrictedToday,
  onOpenDeliveries,
  onChanged,
}: {
  restrictedToday: number
  onOpenDeliveries?: () => void
  onChanged: () => void
}) {
  const [blocks, setBlocks] = useState<ReachOutBlock[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clearTarget, setClearTarget] = useState<ReachOutBlock | null>(null)
  const [clearBusy, setClearBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ blocks?: ReachOutBlock[] }>(
        '/api/v1/ops/reachout-blocks',
      )
      setBlocks(res.blocks ?? [])
    } catch (e) {
      setBlocks([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function confirmClear() {
    if (!clearTarget) return
    setClearBusy(true)
    try {
      await api(
        `/api/v1/ops/reachout-blocks/${encodeURIComponent(clearTarget.phone)}`,
        {
          method: 'DELETE',
        },
      )
      setClearTarget(null)
      await load()
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setClearBusy(false)
    }
  }

  const columns: DataTableColumn<ReachOutBlock>[] = [
    {
      key: 'phone',
      header: 'Nomor',
      cell: (b) => b.phone,
      className: 'font-mono text-xs',
    },
    { key: 'ttl', header: 'Sisa TTL', cell: (b) => formatTtl(b.ttlMs) },
  ]

  return (
    <Card className="overflow-hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Ban className="h-4 w-4 text-destructive" />
          Blokir Reach-out (Ack 463)
          <StatusBadge variant={blocks.length > 0 ? 'destructive' : 'approved'}>
            {blocks.length} nomor
          </StatusBadge>
          {restrictedToday > 0 ? (
            <span className="text-xs font-normal text-muted-foreground">
              · {restrictedToday} skip/fail reachout hari ini
            </span>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-0">
        {error ? (
          <p className="px-4 pt-2 text-sm text-destructive">{error}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 px-4 pt-2">
          <RefreshButton onClick={() => void load()} busy={busy} />
          {onOpenDeliveries ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenDeliveries}
            >
              Lihat pengiriman
            </Button>
          ) : null}
        </div>
        <DataTable
          dense
          columns={columns}
          rows={blocks}
          loading={busy}
          getRowKey={(b) => b.phone}
          empty={<EmptyState title="Belum ada nomor terblokir." />}
          rowActions={(b) => (
            <RowActionDelete
              onClick={() => setClearTarget(b)}
              disabled={busy}
              label="Buka blokir"
            />
          )}
        />
      </CardContent>
      <ConfirmDialog
        open={Boolean(clearTarget)}
        title="Buka blokir reach-out?"
        description={
          clearTarget ? (
            <>
              Nomor <strong className="font-mono">{clearTarget.phone}</strong>{' '}
              akan diizinkan menerima outreach lagi (TTL sisa{' '}
              {formatTtl(clearTarget.ttlMs)}).
            </>
          ) : null
        }
        confirmLabel="Buka blokir"
        variant="default"
        showReason={false}
        busy={clearBusy}
        onConfirm={confirmClear}
        onCancel={() => (!clearBusy ? setClearTarget(null) : undefined)}
      />
    </Card>
  )
}

function statusColumns(
  counts: Record<string, number>,
): DataTableColumn<string>[] {
  return [
    {
      key: 'status',
      header: 'Status',
      cell: (s) => STATUS_LABEL[s] ?? s,
      headerClassName: 'w-56',
    },
    {
      key: 'count',
      header: 'Jumlah',
      cell: (s) => counts[s] ?? 0,
      align: 'right',
    },
  ]
}

const completionColumns: DataTableColumn<{
  reminderId: string
  title: string
  count: number
}>[] = [
  { key: 'title', header: 'Reminder', cell: (r) => r.title },
  { key: 'count', header: 'Jumlah', cell: (r) => r.count, align: 'right' },
]

function activeReminderColumns(
  onOpenReminder: (id: string) => void,
): DataTableColumn<{
  id: string
  title: string
  time: string
  target: string
}>[] {
  return [
    {
      key: 'id',
      header: 'ID',
      cell: (r) => (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0"
          onClick={() => onOpenReminder(r.id)}
        >
          {r.id}
        </Button>
      ),
      className: 'font-mono text-xs',
    },
    { key: 'title', header: 'Judul', cell: (r) => r.title },
    {
      key: 'time',
      header: 'Jam',
      cell: (r) => r.time,
      className: 'whitespace-nowrap',
    },
    { key: 'target', header: 'Target', cell: (r) => r.target },
  ]
}

export function WaConnectionCard() {
  const [data, setData] = useState<WaQrData | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const poll = async () => {
    try {
      const d = await fetchWaQr()
      setData(d)
    } catch {
      // silently ignore
    }
  }

  useEffect(() => {
    void poll()
    timerRef.current = setInterval(() => {
      void poll()
    }, 4000)
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [])

  // Stop polling once connected
  useEffect(() => {
    if (data !== null && data.connected && timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [data])

  if (data === null)
    return (
      <Card>
        <CardContent className="p-4 text-sm text-muted-foreground">
          Memeriksa koneksi WhatsApp…
        </CardContent>
      </Card>
    )

  const connected = data.connected
  const pairingCode = data.pairing?.code

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          {connected ? (
            <Wifi className="h-4 w-4 text-success" />
          ) : (
            <WifiOff className="h-4 w-4 text-muted-foreground" />
          )}
          Koneksi WhatsApp
        </CardTitle>
      </CardHeader>
      <CardContent>
        {connected ? (
          <p className="text-sm font-medium text-success">Tersambung</p>
        ) : data.dataUrl ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Scan QR untuk menghubungkan:
            </p>
            <img
              src={data.dataUrl}
              alt="WhatsApp QR Code"
              className="w-48 h-48 rounded"
            />
            {data.generatedAt && (
              <p className="text-xs text-muted-foreground">
                Dibuat: {new Date(data.generatedAt).toLocaleString('id-ID')}
              </p>
            )}
          </div>
        ) : pairingCode ? (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">Kode pairing:</p>
            <p className="font-mono text-2xl font-bold tracking-widest">
              {pairingCode}
            </p>
            {data.pairing?.generatedAt && (
              <p className="text-xs text-muted-foreground">
                Dibuat:{' '}
                {new Date(data.pairing.generatedAt).toLocaleString('id-ID')}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Belum tersambung. Menunggu QR...
          </p>
        )}
      </CardContent>
    </Card>
  )
}

const failureColumns: DataTableColumn<{
  id: string
  phone: string
  reminderId: string
  status: string
  lastError: string | null
  skipReason: string | null
  updatedAt: string
}>[] = [
  {
    key: 'updatedAt',
    header: 'Waktu',
    cell: (f) => new Date(f.updatedAt).toLocaleString('id-ID'),
    className: 'whitespace-nowrap',
  },
  {
    key: 'status',
    header: 'Status',
    cell: (f) => (
      <StatusBadge variant={deliveryStatusTone(f.status)}>
        {STATUS_LABEL[f.status] ?? f.status}
      </StatusBadge>
    ),
  },
  {
    key: 'phone',
    header: 'Nomor',
    cell: (f) => f.phone,
    className: 'font-mono text-xs',
  },
  { key: 'reminderId', header: 'Reminder', cell: (f) => f.reminderId },
  {
    key: 'reason',
    header: 'Alasan',
    cell: (f) => f.lastError || f.skipReason || '—',
  },
]
