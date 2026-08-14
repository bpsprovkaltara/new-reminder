import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Alert,
  AlertDescription,
  AlertTitle,
  DataStatePanel,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  Input,
  Label,
  Separator,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  TablePagination,
  useToast,
} from '@bpsprovkaltara/design-system'
import { Check, Copy, Plus } from 'lucide-react'
import { api } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'

const PAGE_SIZE = 10

type KeyRow = {
  id: string
  name: string
  keyPrefix: string
  scopes: unknown
  createdAt: string
}

export function SettingsPage() {
  const [keys, setKeys] = useState<KeyRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [scopeRead, setScopeRead] = useState(true)
  const [scopeWrite, setScopeWrite] = useState(false)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [page, setPage] = useState(0)
  const [revokeTarget, setRevokeTarget] = useState<KeyRow | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const { toast: showToast } = useToast()

  useEffect(() => {
    setPage(0)
  }, [keys])

  const usePager = keys.length > PAGE_SIZE
  const pageRows = usePager
    ? keys.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    : keys

  const columns: DataTableColumn<KeyRow>[] = useMemo(
    () => [
      { key: 'name', header: 'Nama', cell: (k) => k.name },
      {
        key: 'prefix',
        header: 'Prefix',
        cell: (k) => k.keyPrefix,
        className: 'font-mono text-xs',
      },
      {
        key: 'scopes',
        header: 'Scopes',
        cell: (k) => JSON.stringify(k.scopes),
        className: 'font-mono text-xs',
      },
      {
        key: 'createdAt',
        header: 'Dibuat',
        cell: (k) => new Date(k.createdAt).toLocaleString('id-ID'),
        className: 'whitespace-nowrap',
      },
    ],
    [],
  )

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ keys?: KeyRow[] }>('/api/v1/api-keys')
      setKeys(res.keys ?? [])
    } catch (e) {
      setKeys([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setCopied(false)
  }, [revealed])

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    const scopes: string[] = []
    if (scopeRead) scopes.push('read')
    if (scopeWrite) scopes.push('write')
    if (!scopes.length) {
      setError('Pilih minimal satu scope.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ key: string }>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), scopes }),
      })
      setRevealed(res.key)
      setNewName('')
      setSheetOpen(false)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return
    setRevokeBusy(true)
    setError(null)
    try {
      await api(
        `/api/v1/api-keys/${encodeURIComponent(revokeTarget.id)}/revoke`,
        {
          method: 'POST',
          body: '{}',
        },
      )
      setRevokeTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRevokeBusy(false)
    }
  }

  async function copyRevealedKey() {
    if (!revealed) return
    try {
      await navigator.clipboard.writeText(revealed)
      setCopied(true)
      showToast({ title: 'API key disalin.' })
    } catch {
      showToast({
        title: 'Gagal menyalin API key.',
        description: 'Salin manual dari blok teks di bawah.',
      })
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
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
              <form
                className="mt-4 space-y-4"
                onSubmit={(e) => void onCreate(e)}
              >
                {error && sheetOpen ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : null}
                <div className="space-y-2">
                  <Label>Nama</Label>
                  <Input
                    value={newName}
                    onChange={(ev) => setNewName(ev.target.value)}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label>Scopes</Label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant={scopeRead ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setScopeRead((v) => !v)}
                    >
                      read
                    </Button>
                    <Button
                      type="button"
                      variant={scopeWrite ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setScopeWrite((v) => !v)}
                    >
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

      {error && !sheetOpen ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : null}

      {revealed ? (
        <Alert variant="warning">
          <AlertTitle>Simpan sekarang — hanya ditampilkan sekali</AlertTitle>
          <AlertDescription className="space-y-4">
            <p className="text-sm leading-6">
              Gunakan key ini untuk integrasi eksternal. Setelah pesan ini
              ditutup, nilai penuh key tidak akan ditampilkan lagi.
            </p>
            <div className="rounded-lg border border-border bg-background p-3">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                API Key Baru
              </p>
              <code className="block break-all font-mono text-sm leading-6 text-foreground">
                {revealed}
              </code>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyRevealedKey()}
              >
                {copied ? (
                  <Check className="mr-2 h-4 w-4" />
                ) : (
                  <Copy className="mr-2 h-4 w-4" />
                )}
                {copied ? 'Tersalin' : 'Salin key'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRevealed(null)}
              >
                Tutup
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      <Separator />

      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">
          Key aktif ({keys.length})
        </p>
        <RefreshButton onClick={() => void load()} busy={busy} />
      </div>

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={busy && keys.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<KeyRow>
              columns={columns}
              rows={pageRows}
              loading={busy}
              getRowKey={(k) => k.id}
              rowActions={(k) => (
                <RowActionDelete
                  onClick={() => setRevokeTarget(k)}
                  disabled={busy}
                  label="Cabut"
                />
              )}
              footer={
                usePager ? (
                  <TablePagination
                    page={page + 1}
                    pageSize={PAGE_SIZE}
                    total={keys.length}
                    onPageChange={(next) => setPage(next - 1)}
                  />
                ) : null
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Cabut API key?"
        description={
          revokeTarget ? (
            <>
              Key <strong>{revokeTarget.name}</strong> (
              <span className="font-mono">{revokeTarget.keyPrefix}</span>) akan
              dicabut dan tidak bisa dipakai lagi.
            </>
          ) : null
        }
        confirmLabel="Cabut"
        busy={revokeBusy}
        showReason={false}
        onConfirm={confirmRevoke}
        onCancel={() => (!revokeBusy ? setRevokeTarget(null) : undefined)}
      />
    </div>
  )
}
