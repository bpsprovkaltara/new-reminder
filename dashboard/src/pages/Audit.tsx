import { useCallback, useEffect, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api } from '../api';

type LogRow = {
  id: string;
  actorAdminId: string | null;
  actorApiKeyId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
};

export function AuditPage() {
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ logs: LogRow[] }>('/api/v1/audit-logs');
      setLogs(res.logs);
    } catch (e) {
      setLogs([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="Audit Log"
        description={logs.length > 0 ? `${logs.length} entri` : 'Log perubahan sistem'}
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
            <RefreshCcw className={cn('mr-2 h-4 w-4', busy && 'animate-spin')} />
            Refresh
          </Button>
        }
      />
      <Card>
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && logs.length === 0 ? 'loading' : error ? 'error' : 'ready'}
            title={error ?? 'Gagal memuat log'}
            onRetry={load}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Waktu</TableHead>
                  <TableHead>Aksi</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>ID target</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="whitespace-nowrap">{new Date(l.createdAt).toLocaleString('id-ID')}</TableCell>
                    <TableCell>{l.action}</TableCell>
                    <TableCell>{l.targetType}</TableCell>
                    <TableCell>{l.targetId ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </BpsDataStatePanel>
        </CardContent>
      </Card>
    </div>
  );
}
