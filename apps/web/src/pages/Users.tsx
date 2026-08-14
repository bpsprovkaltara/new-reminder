import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import {
  DataStatePanel,
  FilterBar,
  PageHeader,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  StatusBadge,
  Textarea,
  useToast,
} from '@bpsprovkaltara/design-system'
import { Plus, Upload } from 'lucide-react'
import { api, parseDaysJson } from '../api'
import { DayOfWeekPicker } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { RowActionDelete, RowActionEdit } from '../components/row-actions'
import { activeTone } from '../lib/status-tone'
import type { User as SharedUser } from '@new-reminder/shared'

export type UserRow = SharedUser

type BulkSummary = {
  total: number
  unique: number
  inserted: number
  updated: number
  skipped: number
  failed: number
  skippedRows: Array<{ line: number; reason: string }>
  errors: Array<{ phone: string; reason: string }>
}

const USER_COLUMNS: DataTableColumn<UserRow>[] = [
  {
    key: 'phone',
    header: 'Nomor',
    cell: (u) => u.phone,
    className: 'font-mono text-xs',
  },
  { key: 'name', header: 'Nama', cell: (u) => u.name },
  { key: 'role', header: 'Role', cell: (u) => u.role },
  {
    key: 'active',
    header: 'Aktif',
    cell: (u) => (
      <StatusBadge variant={activeTone(u.isActive)}>
        {u.isActive ? 'Ya' : 'Tidak'}
      </StatusBadge>
    ),
  },
]

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([])
  const [q, setQ] = useState('')
  const [skip, setSkip] = useState(0)
  const take = 50
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<UserRow | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [newPhone, setNewPhone] = useState('')
  const [newName, setNewName] = useState('')
  const { toast } = useToast()

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ take: String(take), skip: String(skip) })
      if (q.trim()) qs.set('q', q.trim())
      const res = await api<{ users?: UserRow[] }>(`/api/v1/users?${qs}`)
      setUsers(res.users ?? [])
    } catch (e) {
      setUsers([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [q, skip])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({
          phone: newPhone.trim(),
          name: newName.trim(),
          role: 'user',
        }),
      })
      setNewPhone('')
      setNewName('')
      setSheetOpen(false)
      toast({ title: 'Pengguna ditambahkan.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(u: UserRow) {
    setDeleteBusy(true)
    setError(null)
    try {
      await api(`/api/v1/users/${encodeURIComponent(u.phone)}`, {
        method: 'DELETE',
      })
      setDeleteTarget(null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pengguna"
        description="Kelola data pengguna. Reminder otomatis tidak akan dikirim pada hari libur nasional, walaupun hari tersebut termasuk hari kerja pengguna."
        action={
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setBulkOpen(true)}
            >
              <Upload className="mr-2 h-4 w-4" />
              Bulk Add (CSV)
            </Button>
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetTrigger asChild>
                <Button type="button">
                  <Plus className="mr-2 h-4 w-4" />
                  Tambah User
                </Button>
              </SheetTrigger>
              <SheetContent className="w-full sm:max-w-md">
                <SheetHeader>
                  <SheetTitle>Tambah user baru</SheetTitle>
                </SheetHeader>
                <form
                  className="mt-4 space-y-4"
                  onSubmit={(e) => void onCreate(e)}
                >
                  {error && sheetOpen ? (
                    <p className="text-sm text-destructive">{error}</p>
                  ) : null}
                  <div className="space-y-2">
                    <Label>Nomor (tanpa +)</Label>
                    <Input
                      type="tel"
                      inputMode="numeric"
                      value={newPhone}
                      onChange={(ev) => setNewPhone(ev.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Nama</Label>
                    <Input
                      value={newName}
                      onChange={(ev) => setNewName(ev.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" disabled={busy}>
                    Simpan
                  </Button>
                </form>
              </SheetContent>
            </Sheet>
          </div>
        }
      />

      <FilterBar
        onSubmit={() => setSkip(0)}
        onReset={() => {
          setQ('')
          setSkip(0)
        }}
        aria-label="Filter pengguna"
      >
        <div className="space-y-2">
          <Label htmlFor="users-search">Cari nama / nomor</Label>
          <Input
            id="users-search"
            value={q}
            onChange={(ev) => setQ(ev.target.value)}
            placeholder="Opsional"
          />
        </div>
        <div className="flex items-end pb-0.5">
          <Button type="submit" disabled={busy}>
            Cari
          </Button>
        </div>
      </FilterBar>
      {error && !sheetOpen ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={busy && users.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<UserRow>
              columns={USER_COLUMNS}
              rows={users}
              loading={busy}
              getRowKey={(u) => u.phone}
              rowActions={(u) => (
                <>
                  <RowActionEdit onClick={() => setEdit(u)} />
                  <RowActionDelete onClick={() => setDeleteTarget(u)} />
                </>
              )}
              footer={
                <IncrementalTablePager
                  mode="incremental"
                  busy={busy}
                  skip={skip}
                  take={take}
                  currentCount={users.length}
                  onPrev={() => setSkip((s) => Math.max(0, s - take))}
                  onNext={() => setSkip((s) => s + take)}
                />
              }
            />
          </DataStatePanel>
        </CardContent>
      </Card>

      {edit ? (
        <UserEditModal
          user={edit}
          onClose={() => setEdit(null)}
          onSaved={async () => {
            setEdit(null)
            await load()
          }}
          onRequestDelete={(u) => {
            setEdit(null)
            setDeleteTarget(u)
          }}
        />
      ) : null}

      {bulkOpen ? (
        <BulkAddModal
          onClose={() => setBulkOpen(false)}
          onDone={async () => {
            await load()
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Hapus pengguna?"
        description={
          deleteTarget ? (
            <>
              Pengguna <strong>{deleteTarget.name}</strong> (
              {deleteTarget.phone}) akan dihapus permanen. Tindakan ini tidak
              dapat dibatalkan.
              {error ? <p className="mt-2 text-destructive">{error}</p> : null}
            </>
          ) : null
        }
        confirmLabel="Hapus"
        busy={deleteBusy}
        showReason={false}
        onConfirm={() => (deleteTarget ? handleDelete(deleteTarget) : false)}
        onCancel={() => (!deleteBusy ? setDeleteTarget(null) : undefined)}
      />
    </div>
  )
}

function UserEditModal({
  user,
  onClose,
  onSaved,
  onRequestDelete,
}: {
  user: UserRow
  onClose: () => void
  onSaved: () => Promise<void>
  onRequestDelete: (user: UserRow) => void
}) {
  const [name, setName] = useState(user.name)
  const [role, setRole] = useState(user.role)
  const [isActive, setIsActive] = useState(user.isActive)
  const [maxFollowups, setMaxFollowups] = useState(user.maxFollowups)
  const [dayBits, setDayBits] = useState(() =>
    parseDaysJson(user.hariKerja),
  )
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    setErr(null)
    try {
      await api(`/api/v1/users/${encodeURIComponent(user.phone)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          role,
          isActive,
          hariKerja: dayBits,
          maxFollowups,
        }),
      })
      await onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit {user.phone}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {err ? <p className="text-sm text-destructive">{err}</p> : null}
          <div className="space-y-2">
            <Label>Nama</Label>
            <Input value={name} onChange={(ev) => setName(ev.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={(value) => setRole(value as UserRow['role'])}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="user">user</SelectItem>
                <SelectItem value="admin">admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Status:</span>
            <Button
              type="button"
              variant={isActive ? 'outline' : 'default'}
              size="sm"
              onClick={() => setIsActive((prev) => !prev)}
            >
              {isActive ? 'Nonaktifkan' : 'Aktifkan'}
            </Button>
            <span className="text-sm">
              {isActive ? '(sekarang: Aktif)' : '(sekarang: Nonaktif)'}
            </span>
          </div>
          <div className="space-y-2">
            <Label>Max follow-up</Label>
            <Input
              type="number"
              min={0}
              value={maxFollowups}
              onChange={(ev) =>
                setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)
              }
            />
          </div>
          <div className="space-y-2">
            <Label>Hari kerja</Label>
            <DayOfWeekPicker value={dayBits} onChange={setDayBits} />
            <p className="text-xs text-muted-foreground">
              Catatan: reminder otomatis tetap tidak dikirim pada hari libur
              nasional, meskipun hari tersebut termasuk hari kerja.
            </p>
          </div>
          <div className="flex flex-wrap justify-between gap-2 pt-2">
            <div className="flex gap-2">
              <Button type="button" disabled={busy} onClick={() => void save()}>
                Simpan
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                Batal
              </Button>
            </div>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => onRequestDelete(user)}
            >
              Hapus pengguna
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function BulkAddModal({
  onClose,
  onDone,
}: {
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const [csv, setCsv] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [summary, setSummary] = useState<BulkSummary | null>(null)

  async function submit() {
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const res = await api<{ ok?: boolean; summary?: BulkSummary }>(
        '/api/v1/users/bulk',
        {
          method: 'POST',
          body: JSON.stringify({ csv }),
        },
      )
      const rawSummary = res.summary as Partial<BulkSummary> | undefined
      if (!rawSummary) throw new Error('invalid response')
      setSummary({
        total: rawSummary.total ?? 0,
        unique: rawSummary.unique ?? 0,
        inserted: rawSummary.inserted ?? 0,
        updated: rawSummary.updated ?? 0,
        skipped: rawSummary.skipped ?? 0,
        failed: rawSummary.failed ?? 0,
        skippedRows: rawSummary.skippedRows ?? [],
        errors: rawSummary.errors ?? [],
      })
      await onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bulk Add Pengguna (CSV)</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Format per baris: <code>nomor,nama</code>. Nomor diawali{' '}
            <code>0</code> atau <code>62</code>. Pengguna yang sudah ada akan
            diperbarui namanya.
          </p>
          <Textarea
            className="min-h-[160px] font-mono text-sm"
            placeholder={'08123456789,Andi\n628987654321,Budi'}
            value={csv}
            onChange={(ev) => setCsv(ev.target.value)}
            disabled={busy}
          />
          {err ? <p className="text-sm text-destructive">{err}</p> : null}
          {summary ? (
            <div className="space-y-2 rounded border border-border bg-muted/40 p-3 text-sm">
              <div>
                Total baris valid: <strong>{summary.total}</strong> · Unik:{' '}
                <strong>{summary.unique}</strong>
              </div>
              <div>
                Ditambahkan: <strong>{summary.inserted}</strong> · Diperbarui:{' '}
                <strong>{summary.updated}</strong> · Gagal:{' '}
                <strong>{summary.failed}</strong> · Baris dilewati:{' '}
                <strong>{summary.skipped}</strong>
              </div>
              {summary.skippedRows.length > 0 ? (
                <details>
                  <summary className="cursor-pointer">
                    Baris dilewati ({summary.skippedRows.length})
                  </summary>
                  <ul className="ml-4 list-disc">
                    {summary.skippedRows.map((s) => (
                      <li key={s.line}>
                        Baris {s.line}: {s.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {summary.errors.length > 0 ? (
                <details>
                  <summary className="cursor-pointer">
                    Error ({summary.errors.length})
                  </summary>
                  <ul className="ml-4 list-disc">
                    {summary.errors.map((e, i) => (
                      <li key={`${e.phone}-${i}`}>
                        {e.phone}: {e.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
          <div className="flex gap-2">
            <Button
              type="button"
              disabled={busy || !csv.trim()}
              onClick={() => void submit()}
            >
              Proses
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Tutup
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
