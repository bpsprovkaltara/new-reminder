import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  BpsDataStatePanel,
  BpsPageHeader,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  Separator,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@bpsprovkaltara/design-system';
import { Plus, RefreshCcw } from 'lucide-react';
import { cn } from '@bpsprovkaltara/design-system';
import { api } from '../api';

type KeyRow = { id: string; name: string; keyPrefix: string; scopes: unknown; createdAt: string };

export function SettingsPage() {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [scopeRead, setScopeRead] = useState(true);
  const [scopeWrite, setScopeWrite] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ keys: KeyRow[] }>('/api/v1/api-keys');
      setKeys(res.keys);
    } catch (e) {
      setKeys([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const scopes: string[] = [];
    if (scopeRead) scopes.push('read');
    if (scopeWrite) scopes.push('write');
    if (!scopes.length) {
      setError('Pilih minimal satu scope.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ key: string }>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), scopes }),
      });
      setRevealed(res.key);
      setNewName('');
      setSheetOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    if (!confirm('Cabut API key ini?')) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <BpsPageHeader
        title="API Keys"
        description="Kelola akses API untuk integrasi eksternal"
        action={
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Buat API Key
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full sm:max-w-md">
              <SheetHeader>
                <SheetTitle>Buat API key baru</SheetTitle>
              </SheetHeader>
              <form className="mt-4 space-y-3" onSubmit={(e) => void onCreate(e)}>
                {error && sheetOpen ? <p className="text-sm text-destructive">{error}</p> : null}
                <div className="space-y-2">
                  <Label>Nama</Label>
                  <Input value={newName} onChange={(ev) => setNewName(ev.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label>Scopes</Label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant={scopeRead ? 'default' : 'outline'} size="sm" onClick={() => setScopeRead((v) => !v)}>
                      read
                    </Button>
                    <Button type="button" variant={scopeWrite ? 'default' : 'outline'} size="sm" onClick={() => setScopeWrite((v) => !v)}>
                      write
                    </Button>
                  </div>
                </div>
                <Button type="submit" disabled={busy}>
                  Buat
                </Button>
              </form>
            </SheetContent>
          </Sheet>
        }
      />

      {error && !sheetOpen ? <p className="text-sm text-destructive">{error}</p> : null}

      {revealed ? (
        <Alert className="border-amber-300 bg-amber-50">
          <AlertTitle>Simpan sekarang — hanya ditampilkan sekali</AlertTitle>
          <AlertDescription className="space-y-2">
            <pre className="mt-1 break-all rounded-md bg-muted p-3 text-sm">{revealed}</pre>
            <Button type="button" variant="outline" size="sm" onClick={() => setRevealed(null)}>
              Saya sudah menyalin
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Separator />

      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">Key aktif ({keys.length})</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
          <RefreshCcw className={cn('mr-2 h-4 w-4', busy && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          <BpsDataStatePanel
            state={busy && keys.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nama</TableHead>
                  <TableHead>Prefix</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Dibuat</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((k) => (
                  <TableRow key={k.id}>
                    <TableCell>{k.name}</TableCell>
                    <TableCell>{k.keyPrefix}</TableCell>
                    <TableCell>{JSON.stringify(k.scopes)}</TableCell>
                    <TableCell className="whitespace-nowrap">{new Date(k.createdAt).toLocaleString('id-ID')}</TableCell>
                    <TableCell>
                      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void revoke(k.id)}>
                        Cabut
                      </Button>
                    </TableCell>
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
