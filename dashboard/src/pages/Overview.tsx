import { useCallback, useEffect, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsKpiCard,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  EmptyState,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { Activity, RefreshCcw, Send, Users } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api } from '../api';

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
        <BpsPageHeader title="Ringkasan" description="Ikhtisar operasional hari ini" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <BpsDataStatePanel state="loading" title="">{null}</BpsDataStatePanel>
          <BpsDataStatePanel state="loading" title="">{null}</BpsDataStatePanel>
          <BpsDataStatePanel state="loading" title="">{null}</BpsDataStatePanel>
        </div>
      </div>
    );
  }

  const statuses = ['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED'];

  return (
    <div className="space-y-6">
      <BpsPageHeader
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
        <BpsKpiCard
          title="Pengguna Aktif"
          value={String(data.stats.activeUsers)}
          helper={`Total ${data.stats.totalUsers} • Cuti hari ini: ${data.stats.onLeaveToday}`}
          icon={<Users className="h-4 w-4" />}
        />
        <BpsKpiCard
          title="Reminder Aktif"
          value={String(data.activeReminders.length)}
          helper={`Nonaktif ${data.inactiveReminderCount} • Total ${data.totalReminders} definisi`}
          icon={<Activity className="h-4 w-4" />}
        />
        <BpsKpiCard
          title="Delivery SENT"
          value={String(data.deliveryCounts.SENT ?? 0)}
          helper="Pesan terkirim hari ini"
          icon={<Send className="h-4 w-4" />}
        />
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-56">Status</TableHead>
                <TableHead>Jumlah</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
            {statuses.map((s) => (
              <TableRow key={s}>
                <TableCell>{STATUS_LABEL[s] ?? s}</TableCell>
                <TableCell>{data.deliveryCounts[s] ?? 0}</TableCell>
              </TableRow>
            ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <h3 className="text-lg font-semibold">Konfirmasi hadir hari ini</h3>
        {data.stats.completionSummary.length === 0 ? (
          <EmptyState title="Belum ada data." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reminder</TableHead>
                <TableHead>Jumlah</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.stats.completionSummary.map((r) => (
                <TableRow key={r.reminderId}>
                  <TableCell>{r.title}</TableCell>
                  <TableCell>{r.count}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <h3 className="text-lg font-semibold">Reminder aktif</h3>
        {data.activeReminders.length === 0 ? (
          <EmptyState title="Tidak ada reminder aktif." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>Judul</TableHead>
                <TableHead>Jam</TableHead>
                <TableHead>Target</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.activeReminders.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Button type="button" variant="link" className="h-auto p-0" onClick={() => onOpenReminder(r.id)}>
                      {r.id}
                    </Button>
                  </TableCell>
                  <TableCell>{r.title}</TableCell>
                  <TableCell>{r.time}</TableCell>
                  <TableCell>{r.target}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <h3 className="text-lg font-semibold">Kegagalan / skip terbaru</h3>
        {data.recentFailures.length === 0 ? (
          <EmptyState title="Tidak ada baris gagal/skip terbaru." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Waktu</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Nomor</TableHead>
                <TableHead>Reminder</TableHead>
                <TableHead>Alasan</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recentFailures.map((f) => (
                <TableRow key={f.id}>
                  <TableCell className="whitespace-nowrap">{new Date(f.updatedAt).toLocaleString('id-ID')}</TableCell>
                  <TableCell>
                    <StatusBadge
                      status={
                        f.status === 'SENT'
                          ? 'approved'
                          : f.status === 'FAILED'
                            ? 'rejected'
                            : f.status === 'EXPIRED'
                              ? 'rework'
                              : 'pending'
                      }
                    >
                      {STATUS_LABEL[f.status] ?? f.status}
                    </StatusBadge>
                  </TableCell>
                  <TableCell>{f.phone}</TableCell>
                  <TableCell>{f.reminderId}</TableCell>
                  <TableCell>{f.lastError || f.skipReason || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        </CardContent>
      </Card>

    </div>
  );
}
