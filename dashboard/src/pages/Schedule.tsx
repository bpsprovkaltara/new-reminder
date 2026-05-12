import { useCallback, useEffect, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { addDaysYmd, api, parseDaysJson, weekdayMakassar } from '../api';

type RemRow = {
  id: string;
  title: string;
  time: string;
  days: string;
  isActive: boolean;
};

export function SchedulePage() {
  const [serverDate, setServerDate] = useState('');
  const [reminders, setReminders] = useState<RemRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ date: string; reminders: RemRow[] }>('/api/v1/schedule/today');
      setServerDate(res.date);
      setReminders(res.reminders);
    } catch (e) {
      setReminders([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const tomorrowYmd = serverDate ? addDaysYmd(serverDate, 1) : '';

  if (!serverDate && !error) {
    return (
      <div className="space-y-6">
        <BpsPageHeader title="Jadwal (hari aktif)" description="Reminder yang aktif hari ini dan besok" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardContent className="p-0">
              <BpsDataStatePanel state="loading" title="">
                {null}
              </BpsDataStatePanel>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-0">
              <BpsDataStatePanel state="loading" title="">
                {null}
              </BpsDataStatePanel>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>;

  const todayD = weekdayMakassar(new Date(`${serverDate}T12:00:00+08:00`));
  const tomorrowD = weekdayMakassar(new Date(`${tomorrowYmd}T12:00:00+08:00`));

  const active = reminders.filter((r) => r.isActive);
  const forDay = (d: number) =>
    active.filter((r) => {
      const days = parseDaysJson(r.days);
      return days.includes(d);
    });

  const todayList = forDay(todayD).sort((a, b) => a.time.localeCompare(b.time));
  const tomorrowList = forDay(tomorrowD).sort((a, b) => a.time.localeCompare(b.time));

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="Jadwal (hari aktif)"
        description={`Server: ${serverDate} — besok: ${tomorrowYmd}`}
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
            <RefreshCcw className={cn('mr-2 h-4 w-4', busy && 'animate-spin')} />
            Refresh
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Hari ini</CardTitle>
          </CardHeader>
          <CardContent>
            {todayList.length === 0 ? (
              <EmptyState title="Tidak ada reminder aktif untuk hari ini." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Jam</TableHead>
                    <TableHead>ID</TableHead>
                    <TableHead>Judul</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {todayList.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{r.time}</TableCell>
                      <TableCell>{r.id}</TableCell>
                      <TableCell>{r.title}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Besok</CardTitle>
          </CardHeader>
          <CardContent>
            {tomorrowList.length === 0 ? (
              <EmptyState title="Tidak ada reminder aktif untuk hari kalender berikutnya." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Jam</TableHead>
                    <TableHead>ID</TableHead>
                    <TableHead>Judul</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tomorrowList.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{r.time}</TableCell>
                      <TableCell>{r.id}</TableCell>
                      <TableCell>{r.title}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
