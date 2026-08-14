import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  DataStatePanel,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  TablePagination,
  useToast,
} from '@bpsprovkaltara/design-system'
import { Plus } from 'lucide-react'
import { api } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete, RowActionDetail } from '../components/row-actions'
import type { Team as SharedTeam } from '@new-reminder/shared'

const PAGE_SIZE = 10

export type TeamRow = SharedTeam

export function TeamsPage({
  onOpenTeam,
}: {
  onOpenTeam: (id: string) => void
}) {
  const [rows, setRows] = useState<TeamRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [newId, setNewId] = useState('')
  const [newName, setNewName] = useState('')
  const [idTouched, setIdTouched] = useState(false)
  const [page, setPage] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<TeamRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const { toast } = useToast()

  useEffect(() => {
    setPage(0)
  }, [rows])

  const usePager = rows.length > PAGE_SIZE
  const pageRows = usePager
    ? rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    : rows

  const columns: DataTableColumn<TeamRow>[] = useMemo(
    () => [
      {
        key: 'id',
        header: 'ID',
        cell: (t) => (
          <Button
            type="button"
            variant="link"
            className="h-auto p-0"
            onClick={() => onOpenTeam(t.id)}
          >
            {t.id}
          </Button>
        ),
        className: 'font-mono text-xs',
      },
      { key: 'name', header: 'Nama', cell: (t) => t.name },
      {
        key: 'member_count',
        header: 'Anggota',
        cell: (t) => t.memberCount ?? 0,
        align: 'right',
      },
    ],
    [onOpenTeam],
  )

  function slugify(input: string): string {
    return input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, 64)
  }

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ teams?: TeamRow[] }>('/api/v1/teams')
      setRows(res.teams ?? [])
    } catch (e) {
      setRows([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    const id = slugify(newId.trim() || newName.trim())
    const name = newName.trim()
    if (!id) {
      setError(
        'ID tim tidak valid setelah dinormalisasi. Gunakan huruf, angka, "-" atau "_".',
      )
      return
    }
    if (!name) return
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      setError(`ID hasil "${id}" tidak valid. Coba ID lain.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api('/api/v1/teams', {
        method: 'POST',
        body: JSON.stringify({ id, name }),
      })
      setNewId('')
      setNewName('')
      setIdTouched(false)
      setSheetOpen(false)
      toast({ title: 'Tim dibuat.' })
      await load()
      onOpenTeam(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleteBusy(true)
    setError(null)
    try {
      await api(`/api/v1/teams/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      })
      setDeleteTarget(null)
      toast({ title: 'Tim dihapus.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tim Kerja"
        description="Kelompokkan pegawai menjadi tim agar reminder dapat menarget satu tim sekaligus."
        action={
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button">
                <Plus className="mr-2 h-4 w-4" />
                Buat Tim
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full overflow-y-auto sm:max-w-md">
              <SheetHeader>
                <SheetTitle>Buat tim baru</SheetTitle>
              </SheetHeader>
              <form
                className="mt-4 space-y-4"
                onSubmit={(e) => void onCreate(e)}
              >
                {error ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : null}
                <div className="space-y-2">
                  <Label>Nama</Label>
                  <Input
                    value={newName}
                    onChange={(ev) => {
                      setNewName(ev.target.value)
                      if (!idTouched) setNewId(slugify(ev.target.value))
                    }}
                    placeholder="Tim Kerja A"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label>ID tim (slug otomatis dari nama, bisa diedit)</Label>
                  <Input
                    value={newId}
                    onChange={(ev) => {
                      setIdTouched(true)
                      setNewId(slugify(ev.target.value))
                    }}
                    placeholder="tim-kerja-a"
                  />
                  <p className="text-xs text-muted-foreground">
                    Huruf kecil, angka, &quot;-&quot;, atau &quot;_&quot;. Maks
                    64 karakter.
                  </p>
                </div>
                <Button type="submit" disabled={busy}>
                  Simpan tim
                </Button>
              </form>
            </SheetContent>
          </Sheet>
        }
      />

      <div className="flex items-center justify-end">
        <RefreshButton onClick={() => void load()} busy={busy} />
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={busy && rows.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<TeamRow>
              columns={columns}
              rows={pageRows}
              loading={busy}
              getRowKey={(t) => t.id}
              rowActions={(t) => (
                <>
                  <RowActionDetail onClick={() => onOpenTeam(t.id)} />
                  <RowActionDelete
                    onClick={() => setDeleteTarget(t)}
                    disabled={busy}
                    label="Hapus tim"
                  />
                </>
              )}
              footer={
                usePager ? (
                  <TablePagination
                    page={page + 1}
                    pageSize={PAGE_SIZE}
                    total={rows.length}
                    onPageChange={(next) => setPage(next - 1)}
                  />
                ) : null
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Hapus tim?"
        description={
          deleteTarget ? (
            <>
              Tim <strong>{deleteTarget.name}</strong> akan dihapus. Anggota
              akan dilepas dari tim ini.
            </>
          ) : null
        }
        confirmLabel="Hapus"
        busy={deleteBusy}
        showReason={false}
        onConfirm={confirmDelete}
        onCancel={() => (!deleteBusy ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}
