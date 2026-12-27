import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { KpiCard } from '@/components/ui/kpi-card'
import { PageHeader } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { EmptyState } from '@/components/patterns/empty-state'
import { StatusBadge } from '@/components/ui/status-badge'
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
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import {
  botAdminStateMeta,
  botConnectionStateMeta,
} from '../components/WhatsappBotsSection'
import { deliveryStatusTone } from '../lib/status-tone'
import { fadeIn } from '../lib/motion'
import {
  useClearReachOutBlock,
  useOverview,
  useReachOutBlocks,
  useWaQr,
  useWaSessionStatus,
  useWhatsappBots,
} from '../queries'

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
  deliveryCounts: Partial<Record<string, number>>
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
    queueRead?: 'ok' | 'unknown'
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

export const Route = createFileRoute('/_authenticated/')({
  staticData: { label: 'Ringkasan' },
  component: OverviewRoute,
})

function OverviewRoute() {
  const navigate = useNavigate()
  return (
    <OverviewPage
      onOpenReminder={(id) =>
        void navigate({ to: '/reminder/$id', params: { id } })
      }
      onOpenDeliveries={() =>
        void navigate({ to: '/deliveries', search: { status: 'SKIPPED' } })
      }
    />
  )
}

export function OverviewPage({
  onOpenReminder,
  onOpenDeliveries,
}: {
  onOpenReminder: (id: string) => void
  onOpenDeliveries?: () => void
}) {
  const overviewQuery = useOverview<unknown>()
  const data = overviewQuery.data
    ? normalizeOverviewData(overviewQuery.data)
    : null
  const error = overviewQuery.error?.message ?? null
  const busy = overviewQuery.isFetching

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Ringkasan"
          description="Ikhtisar operasional hari ini"
        />
        <p role="alert" className={`text-sm text-destructive ${fadeIn}`}>
          {error}
        </p>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Ringkasan"
          description="Ikhtisar operasional hari ini"
        />
        <div
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
          aria-busy="true"
          aria-label="Memuat ringkasan"
        >
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-[116px] w-full rounded-lg" />
          ))}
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
  const sentToday = data.deliveryCounts.SENT ?? 0
  const completionRatePct =
    sentToday > 0 ? Math.round((completedToday / sentToday) * 1000) / 10 : null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Ringkasan"
        description={`Tanggal operasi: ${data.date}`}
        action={
          <RefreshButton
            onClick={() => void overviewQuery.refetch()}
            busy={busy}
          />
        }
      />
      <div
        className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 ${fadeIn}`}
      >
        <KpiCard
          title="Pengguna aktif"
          value={String(data.stats.activeUsers)}
          helper={`Total ${data.stats.totalUsers} · Cuti hari ini: ${data.stats.onLeaveToday}`}
          icon={<Users />}
          accent="brand"
        />
        <KpiCard
          title="Reminder aktif"
          value={String(data.activeReminders.length)}
          helper={`Nonaktif ${data.inactiveReminderCount} · Total ${data.totalReminders} definisi`}
          icon={<Activity />}
          accent="info"
        />
        <KpiCard
          title="Terkirim hari ini"
          value={String(sentToday)}
          helper="Pesan WhatsApp berstatus SENT"
          icon={<Send />}
          accent="success"
        />
        <KpiCard
          title="Tingkat konfirmasi"
          value={completionRatePct == null ? '—' : `${completionRatePct}%`}
          helper={`${completedToday} konfirmasi / ${sentToday} terkirim`}
          icon={<Percent />}
          accent="accent"
        />
        <KpiCard
          title="Antrian outbound"
          value={
            ops?.queueRead === 'unknown'
              ? '—'
              : String(ops?.outboundQueueDepth ?? 0)
          }
          helper={
            ops?.queueRead === 'unknown'
              ? 'Antrean tidak terbaca'
              : ops
                ? `waiting ${ops.queueCounts.waiting} · active ${ops.queueCounts.active} · delayed ${ops.queueCounts.delayed}`
                : 'Memuat…'
          }
          icon={<Layers />}
          accent={ops?.queueRead === 'unknown' ? 'warning' : 'brand'}
        />
      </div>

      <WaConnectionCard />
      <ReachOutOpsCard
        restrictedToday={ops?.reachoutRestrictedToday ?? 0}
        onOpenDeliveries={onOpenDeliveries}
        onChanged={() => void overviewQuery.refetch()}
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
                · {completionRatePct}%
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
  const [clearTarget, setClearTarget] = useState<ReachOutBlock | null>(null)
  const blocksQuery = useReachOutBlocks<ReachOutBlock>()
  const clearBlock = useClearReachOutBlock(clearTarget?.phone ?? '')
  const blocks = blocksQuery.data ?? []
  const listBusy = blocksQuery.isFetching
  const error =
    clearBlock.error?.message ?? blocksQuery.error?.message ?? null

  async function confirmClear() {
    if (!clearTarget) return
    try {
      await clearBlock.mutateAsync()
      setClearTarget(null)
      onChanged()
    } catch {
      // Error surface via clearBlock.error / role=alert below.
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
          <p role="alert" className={`px-4 pt-2 text-sm text-destructive ${fadeIn}`}>
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 px-4 pt-2">
          <RefreshButton
            onClick={() => void blocksQuery.refetch()}
            busy={listBusy}
          />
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
          loading={listBusy}
          getRowKey={(b) => b.phone}
          empty={<EmptyState title="Belum ada nomor terblokir." />}
          rowActions={(b) => (
            <RowActionDelete
              onClick={() => setClearTarget(b)}
              disabled={listBusy || clearBlock.isPending}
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
        busy={clearBlock.isPending}
        onConfirm={confirmClear}
        onCancel={() => (!clearBlock.isPending ? setClearTarget(null) : undefined)}
      />
    </Card>
  )
}

function statusColumns(
  counts: Partial<Record<string, number>>,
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
  const qrQuery = useWaQr()
  const sessionQuery = useWaSessionStatus()
  const botsQuery = useWhatsappBots()
  const sessionState = sessionQuery.data?.state ?? 'unknown'
  const data = qrQuery.data
  const primaryBot =
    botsQuery.data?.bots.find((b) => b.isPrimary) ??
    botsQuery.data?.bots[0] ??
    null

  if (!data)
    return (
      <Card>
        <CardContent className="p-4 text-sm text-muted-foreground">
          Memeriksa koneksi WhatsApp…
        </CardContent>
      </Card>
    )

  const connected = data.connected
  const adminMeta = primaryBot ? botAdminStateMeta(primaryBot.adminState) : null
  const connMeta = primaryBot
    ? botConnectionStateMeta(primaryBot.connectionState)
    : null

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          {connected ? (
            <Wifi className="h-4 w-4 text-success" />
          ) : (
            <WifiOff className="h-4 w-4 text-muted-foreground" />
          )}
          {primaryBot ? primaryBot.name : 'Koneksi WhatsApp'}
        </CardTitle>
        {primaryBot && adminMeta && connMeta ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono">
              {primaryBot.phone ?? 'Belum dipasangkan'}
            </span>
            <StatusBadge variant={adminMeta.tone}>{adminMeta.label}</StatusBadge>
            <StatusBadge variant={connMeta.tone}>{connMeta.label}</StatusBadge>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{sessionState}</p>
        )}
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
              alt="Kode QR WhatsApp"
              className="h-48 w-48 rounded-md border border-border bg-background p-2"
            />
            {data.generatedAt && (
              <p className="text-xs text-muted-foreground">
                Dibuat: {new Date(data.generatedAt).toLocaleString('id-ID')}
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
