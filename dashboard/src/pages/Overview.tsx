import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DataStatePanel,
  KpiCard,
  PageHeader,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  StatusBadge,
} from '@bpsprovkaltara/design-system';
import { Activity, RefreshCcw, Send, Users, Wifi, WifiOff } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api, fetchWaQr, type WaQrData } from '../api';
import { DataTable, type DataTableColumn } from '../components/data-table';

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Antrian',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  SKIPPED: 'Dilewati',
  EXPIRED: 'Kadaluarsa',
};

type OverviewData = {
  date: string;
  stats: {
    totalUsers: number;
    activeUsers: number;
    onLeaveToday: number;
    completionSummary: Array<{ reminderId: string; title: string; count: number }>;
  };
  activeReminders: Array<{ id: string; title: string; time: string; target: string }>;
  inactiveReminderCount: number;
  totalReminders: number;
  deliveryCounts: Record<string, number>;
  recentFailures: Array<{
    id: string;
    phone: string;
    reminderId: string;
    status: string;
    lastError: string | null;
    skipReason: string | null;
    updatedAt: string;
  }>;
};

export function OverviewPage({ onOpenReminder }: { onOpenReminder: (id: string) => void }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await api<OverviewData>('/api/v1/overview'));
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) {
    return (
      <div className="space-y-6">
        <PageHeader title="Ringkasan" description="Ikhtisar operasional hari ini" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <DataStatePanel state="loading" title="">{null}</DataStatePanel>
          <DataStatePanel state="loading" title="">{null}</DataStatePanel>
          <DataStatePanel state="loading" title="">{null}</DataStatePanel>
        </div>
      </div>
    );
  }

  const statuses = ['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED'];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Ringkasan"
        description={`Tanggal operasi: ${data.date}`}
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
            <RefreshCcw className={cn('mr-2 h-4 w-4', busy && 'animate-spin')} />
            Muat ulang
          </Button>
        }
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
          value={String(data.deliveryCounts.SENT ?? 0)}
          helper="Pesan terkirim hari ini"
          icon={<Send className="h-4 w-4" />}
        />
      </div>

      <WaConnectionCard />

      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Status Pengiriman Hari Ini</CardTitle>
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
          <CardTitle className="text-base">Konfirmasi Hadir Hari Ini</CardTitle>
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
            empty={<EmptyState title="Tidak ada reminder aktif." />}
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
            empty={<EmptyState title="Tidak ada baris gagal/skip terbaru." />}
          />
        </CardContent>
      </Card>

    </div>
  );
}

function failureTone(status: string) {
  if (status === 'SENT') return 'approved' as const;
  if (status === 'FAILED') return 'rejected' as const;
  if (status === 'EXPIRED') return 'rework' as const;
  return 'pending' as const;
}

function statusColumns(counts: Record<string, number>): DataTableColumn<string>[] {
  return [
    { key: 'status', header: 'Status', cell: (s) => STATUS_LABEL[s] ?? s, headerClassName: 'w-56' },
    { key: 'count', header: 'Jumlah', cell: (s) => counts[s] ?? 0, align: 'right' },
  ];
}

const completionColumns: DataTableColumn<{ reminderId: string; title: string; count: number }>[] = [
  { key: 'title', header: 'Reminder', cell: (r) => r.title },
  { key: 'count', header: 'Jumlah', cell: (r) => r.count, align: 'right' },
];

function activeReminderColumns(
  onOpenReminder: (id: string) => void,
): DataTableColumn<{ id: string; title: string; time: string; target: string }>[] {
  return [
    {
      key: 'id',
      header: 'ID',
      cell: (r) => (
        <Button type="button" variant="link" className="h-auto p-0" onClick={() => onOpenReminder(r.id)}>
          {r.id}
        </Button>
      ),
      className: 'font-mono text-xs',
    },
    { key: 'title', header: 'Judul', cell: (r) => r.title },
    { key: 'time', header: 'Jam', cell: (r) => r.time, className: 'whitespace-nowrap' },
    { key: 'target', header: 'Target', cell: (r) => r.target },
  ];
}

export function WaConnectionCard() {
  const [data, setData] = useState<WaQrData | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const poll = async () => {
    try {
      const d = await fetchWaQr();
      setData(d);
    } catch {
      // silently ignore
    }
  };

  useEffect(() => {
    void poll();
    timerRef.current = setInterval(() => {
      void poll();
    }, 4000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stop polling once connected
  useEffect(() => {
    if (data?.connected && timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, [data?.connected]);

  const connected = data?.connected ?? false;
  const pairingCode = data?.pairing?.code ?? null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          {connected ? (
            <Wifi className="h-4 w-4 text-green-500" />
          ) : (
            <WifiOff className="h-4 w-4 text-muted-foreground" />
          )}
          Koneksi WhatsApp
        </CardTitle>
      </CardHeader>
      <CardContent>
        {connected ? (
          <p className="text-sm text-green-600 font-medium">Tersambung</p>
        ) : data?.dataUrl ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Scan QR untuk menghubungkan:</p>
            <img src={data.dataUrl} alt="WhatsApp QR Code" className="w-48 h-48 rounded" />
            {data.generatedAt && (
              <p className="text-xs text-muted-foreground">
                Dibuat: {new Date(data.generatedAt).toLocaleString('id-ID')}
              </p>
            )}
          </div>
        ) : pairingCode ? (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">Kode pairing:</p>
            <p className="font-mono text-2xl font-bold tracking-widest">{pairingCode}</p>
            {data?.pairing?.generatedAt && (
              <p className="text-xs text-muted-foreground">
                Dibuat: {new Date(data.pairing.generatedAt).toLocaleString('id-ID')}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {data ? 'Belum tersambung. Menunggu QR...' : 'Memuat status...'}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

const failureColumns: DataTableColumn<{
  id: string;
  phone: string;
  reminderId: string;
  status: string;
  lastError: string | null;
  skipReason: string | null;
  updatedAt: string;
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
      <StatusBadge status={failureTone(f.status)}>{STATUS_LABEL[f.status] ?? f.status}</StatusBadge>
    ),
  },
  { key: 'phone', header: 'Nomor', cell: (f) => f.phone, className: 'font-mono text-xs' },
  { key: 'reminderId', header: 'Reminder', cell: (f) => f.reminderId },
  { key: 'reason', header: 'Alasan', cell: (f) => f.lastError || f.skipReason || '—' },
];
