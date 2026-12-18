import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { FormSheet } from '@/components/form-sheet'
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
  const listBusy = keysQuery.isFetching
  const loadError = error ?? keysQuery.error?.message ?? null
  const sheetError = sheetOpen ? error : null

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setError(null)
  }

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
          <FormSheet
            open={sheetOpen}
            onOpenChange={handleSheetOpenChange}
            trigger={
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Buat API Key
              </Button>
            }
            title="Buat API key baru"
            description="Nilai penuh key hanya ditampilkan sekali setelah dibuat."
            error={sheetError}
            busy={createKey.isPending}
            submitLabel="Buat"
            onSubmit={(e) => void onCreate(e)}
          >
            <FormField id="api-key-name" label="Nama">
              <Input
                id="api-key-name"
                value={newName}
                onChange={(ev) => setNewName(ev.target.value)}
                required
              />
            </FormField>
            <FormField
              label="Scopes"
              hint="Pilih minimal satu scope untuk key ini."
            >
              <div
                role="group"
                aria-label="Scopes API key"
                className="space-y-2"
              >
                <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                  <Checkbox
                    id="api-key-scope-read"
                    checked={scopeRead}
                    onCheckedChange={(checked) =>
                      setScopeRead(checked === true)
                    }
                  />
                  <Label
                    htmlFor="api-key-scope-read"
                    className="cursor-pointer font-normal"
                  >
                    read — baca data lewat API
                  </Label>
                </div>
                <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                  <Checkbox
                    id="api-key-scope-write"
                    checked={scopeWrite}
                    onCheckedChange={(checked) =>
                      setScopeWrite(checked === true)
                    }
                  />
                  <Label
                    htmlFor="api-key-scope-write"
                    className="cursor-pointer font-normal"
                  >
                    write — kirim notifikasi / mutasi
                  </Label>
                </div>
              </div>
            </FormField>
          </FormSheet>
        }
      />

      {loadError && !sheetOpen ? (
        <p className="text-sm text-destructive" role="alert">
          {loadError}
        </p>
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
          busy={listBusy}
        />
      </div>

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={listBusy && keys.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<KeyRow>
              columns={columns}
              rows={pageRows}
              loading={listBusy}
              getRowKey={(k) => k.id}
              rowActions={(k) => (
                <RowActionDelete
                  onClick={() => setRevokeTarget(k)}
                  disabled={listBusy}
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
