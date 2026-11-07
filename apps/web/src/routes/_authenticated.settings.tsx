import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { TablePagination } from '@/components/ui/table-pagination'
import { useToast } from '@/hooks/use-toast'
import { Check, Copy, Plus } from 'lucide-react'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import { useApiKeys, useCreateApiKey, useRevokeApiKey } from '../queries'

const PAGE_SIZE = 10

type KeyRow = {
  id: string
  name: string
  keyPrefix: string
  scopes: unknown
  createdAt: string
}

export const Route = createFileRoute('/_authenticated/settings')({
  staticData: { label: 'API Keys' },
  beforeLoad: ({ context }) => {
    if (context.me.kind !== 'admin') throw redirect({ to: '/' })
  },
  component: SettingsPage,
})

export function SettingsPage() {
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [scopeRead, setScopeRead] = useState(true)
  const [scopeWrite, setScopeWrite] = useState(false)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [page, setPage] = useState(0)
  const [revokeTarget, setRevokeTarget] = useState<KeyRow | null>(null)
  const { toast: showToast } = useToast()
  const keysQuery = useApiKeys<{ keys?: KeyRow[] }>()
  const createKey = useCreateApiKey()
  const revokeKey = useRevokeApiKey(revokeTarget?.id ?? '')
  const keys = keysQuery.data?.keys ?? []
  const busy = keysQuery.isFetching || createKey.isPending
  const loadError = error ?? keysQuery.error?.message ?? null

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
    setError(null)
    try {
      const res = await createKey.mutateAsync({ name: newName.trim(), scopes })
      setRevealed(res.key)
      setNewName('')
      setSheetOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return
    setError(null)
    try {
      await revokeKey.mutateAsync()
      setRevokeTarget(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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

      {loadError && !sheetOpen ? (
        <p className="text-sm text-destructive">{loadError}</p>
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
        <RefreshButton
          onClick={() => void keysQuery.refetch()}
          busy={busy}
        />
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
        busy={revokeKey.isPending}
        showReason={false}
        onConfirm={confirmRevoke}
        onCancel={() => (!revokeKey.isPending ? setRevokeTarget(null) : undefined)}
      />
    </div>
  )
}
