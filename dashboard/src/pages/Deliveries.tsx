import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { api } from '../api';

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Antrian',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  SKIPPED: 'Dilewati',
  EXPIRED: 'Kadaluarsa',
};

type DeliveryItem = {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  kind: string;
  followupSeq: number | null;
  slotTime: string;
  status: string;
  sentAt: string | null;
  createdAt: string;
};

export function DeliveriesPage({ reminderIds }: { reminderIds: string[] }) {
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('');
  const [reminderId, setReminderId] = useState('');
  const [phone, setPhone] = useState('');
  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filters = useRef({ date, status, reminderId, phone });
  filters.current = { date, status, reminderId, phone };

  const fetchPage = useCallback(async (cursor: string | null, append: boolean) => {
    const f = filters.current;
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ take: '50' });
      if (f.date) qs.set('date', f.date);
      if (f.status) qs.set('status', f.status);
      if (f.reminderId) qs.set('reminderId', f.reminderId);
      if (f.phone.trim()) qs.set('phone', f.phone.trim());
      if (cursor) qs.set('cursor', cursor);
      const res = await api<{ items: DeliveryItem[]; nextCursor: string | null }>(`/api/v1/deliveries?${qs}`);
      setItems((prev) => (append ? [...prev, ...res.items] : res.items));
      setNextCursor(res.nextCursor);
    } catch (e) {
      if (!append) setItems([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void fetchPage(null, false);
  }, [date, status, reminderId, fetchPage]);

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="Riwayat Pengiriman"
        description={items.length > 0 ? `${items.length} catatan` : 'Log pengiriman WhatsApp'}
      />
      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-2">
              <Label>Tanggal</Label>
              <Input type="date" value={date} onChange={(ev) => setDate(ev.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={status || '__all'} onValueChange={(v) => setStatus(v === '__all' ? '' : v)}>
                <SelectTrigger>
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
              <Select value={reminderId || '__all'} onValueChange={(v) => setReminderId(v === '__all' ? '' : v)}>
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
              <Input type="tel" inputMode="numeric" value={phone} onChange={(ev) => setPhone(ev.target.value)} />
            </div>
            <div className="flex items-end">
              <Button type="button" onClick={() => void fetchPage(null, false)} disabled={busy}>
                Terapkan
              </Button>
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => { setDate(''); setStatus(''); setReminderId(''); setPhone(''); }}
              >
                Reset
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
      <Separator />
      <Card>
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && items.length === 0 ? 'loading' : error ? 'error' : 'ready'}
            title={error ?? ''}
            onRetry={() => void fetchPage(null, false)}
          >
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tanggal</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Nomor</TableHead>
                  <TableHead>Reminder</TableHead>
                  <TableHead>Slot</TableHead>
                  <TableHead>Dibuat</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((it) => (
                  <TableRow key={it.id}>
                    <TableCell>{it.date}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={
                          it.status === 'SENT'
                            ? 'approved'
                            : it.status === 'FAILED'
                              ? 'rejected'
                              : it.status === 'EXPIRED'
                                ? 'rework'
                                : 'pending'
                        }
                      >
                        {STATUS_LABEL[it.status] ?? it.status}
                      </StatusBadge>
                    </TableCell>
                    <TableCell>{it.phone}</TableCell>
                    <TableCell>{it.reminderId}</TableCell>
                    <TableCell>{it.slotTime}</TableCell>
                    <TableCell className="whitespace-nowrap">{new Date(it.createdAt).toLocaleString('id-ID')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {nextCursor ? (
              <div className="p-4">
                <Button type="button" variant="outline" disabled={busy} onClick={() => void fetchPage(nextCursor, true)}>
                  Muat lebih banyak
                </Button>
              </div>
            ) : null}
          </>
          </BpsDataStatePanel>
        </CardContent>
      </Card>
    </div>
  );
}
