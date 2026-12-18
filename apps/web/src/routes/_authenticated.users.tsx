import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FormSheet } from '@/components/form-sheet'
import { Checkbox } from '@/components/ui/checkbox'
import { FormField } from '@/components/ui/form-field'
import { StatusBadge } from '@/components/ui/status-badge'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { Plus, Upload } from 'lucide-react'
import { parseDaysJson } from '../api'
import { DayOfWeekPicker } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { RowActionDelete, RowActionEdit } from '../components/row-actions'
import { activeTone } from '../lib/status-tone'
import type { User as SharedUser } from '@new-reminder/shared'
import {
  useBulkUsers,
  useCreateUser,
  useDeleteUser,
  useUpdateUser,
  useUsers,
} from '../queries'

export const Route = createFileRoute('/_authenticated/users')({
  staticData: { label: 'Pengguna' },
  component: UsersPage,
})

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
  const [q, setQ] = useState('')
  const [skip, setSkip] = useState(0)
  const take = 50
  const [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<UserRow | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [newPhone, setNewPhone] = useState('')
  const [newName, setNewName] = useState('')
  const { toast } = useToast()
  const search = new URLSearchParams({ take: String(take), skip: String(skip) })
  if (q.trim()) search.set('q', q.trim())
  const usersQuery = useUsers(search.toString())
  const createUser = useCreateUser()
  const deleteUser = useDeleteUser(deleteTarget?.phone ?? '')
  const users = usersQuery.data ?? []
  const listBusy = usersQuery.isFetching
  const loadError = error ?? usersQuery.error?.message ?? null

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setError(null)
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      await createUser.mutateAsync({
          phone: newPhone.trim(),
          name: newName.trim(),
          role: 'user',
        })
      setNewPhone('')
      setNewName('')
      setSheetOpen(false)
      toast({ title: 'Pengguna ditambahkan.' })
      await usersQuery.refetch()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleDelete() {
    setError(null)
    try {
      await deleteUser.mutateAsync()
      setDeleteTarget(null)
      await usersQuery.refetch()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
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
            <FormSheet
              open={sheetOpen}
              onOpenChange={handleSheetOpenChange}
              trigger={
                <Button type="button">
                  <Plus className="mr-2 h-4 w-4" />
                  Tambah User
                </Button>
              }
              title="Tambah user baru"
              description="Nomor WhatsApp tanpa tanda +. Role default: user."
              error={error && sheetOpen ? error : null}
              busy={createUser.isPending}
              submitLabel="Simpan"
              onSubmit={(e) => void onCreate(e)}
            >
              <FormField id="user-new-phone" label="Nomor (tanpa +)">
                <Input
                  id="user-new-phone"
                  type="tel"
                  inputMode="numeric"
                  value={newPhone}
                  onChange={(ev) => setNewPhone(ev.target.value)}
                  required
                  autoComplete="tel"
                />
              </FormField>
              <FormField id="user-new-name" label="Nama">
                <Input
                  id="user-new-name"
                  value={newName}
                  onChange={(ev) => setNewName(ev.target.value)}
                  required
                  autoComplete="name"
                />
              </FormField>
            </FormSheet>
          </div>
        }
      />

      <FilterBar
        onSubmit={() => setSkip(0)}
        onReset={() => {
          setQ('')
          setSkip(0)
        }}
        submitLabel="Cari"
        submitDisabled={listBusy}
        aria-label="Filter pengguna"
      >
        <FormField id="users-search" label="Cari nama / nomor">
          <Input
            id="users-search"
            value={q}
            onChange={(ev) => setQ(ev.target.value)}
            placeholder="Opsional"
          />
        </FormField>
      </FilterBar>
      {loadError && !sheetOpen && !edit ? (
        <p className="text-sm text-destructive" role="alert">
          {loadError}
        </p>
      ) : null}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <DataStatePanel
            state={listBusy && users.length === 0 ? 'loading' : 'ready'}
            title=""
          >
            <DataTable<UserRow>
              columns={USER_COLUMNS}
              rows={users}
              loading={listBusy}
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
                  busy={listBusy}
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
            await usersQuery.refetch()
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
            await usersQuery.refetch()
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
        busy={deleteUser.isPending}
        showReason={false}
        onConfirm={() => (deleteTarget ? handleDelete() : false)}
        onCancel={() => (!deleteUser.isPending ? setDeleteTarget(null) : undefined)}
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
  const updateUser = useUpdateUser(user.phone)
  const [err, setErr] = useState<string | null>(null)
  const busy = updateUser.isPending

  async function save(e: FormEvent) {
    e.preventDefault()
    setErr(null)
    try {
      await updateUser.mutateAsync({
        name,
        role,
        isActive,
        hariKerja: dayBits,
        maxFollowups,
      })
      await onSaved()
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <FormSheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
      size="lg"
      title={`Edit ${user.phone}`}
      description="Perbarui profil, hari kerja, dan status pengguna."
      error={err}
      busy={busy}
      submitLabel="Simpan"
      onSubmit={(e) => void save(e)}
    >
      <FormField id="user-edit-name" label="Nama">
        <Input
          id="user-edit-name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          required
        />
      </FormField>
      <FormField id="user-edit-role" label="Role">
        <Select
          value={role}
          onValueChange={(value) => setRole(value as UserRow['role'])}
        >
          <SelectTrigger id="user-edit-role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="user">user</SelectItem>
            <SelectItem value="admin">admin</SelectItem>
          </SelectContent>
        </Select>
      </FormField>
      <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
        <Checkbox
          id="user-edit-active"
          checked={isActive}
          onCheckedChange={(checked) => setIsActive(checked === true)}
          disabled={busy}
        />
        <Label htmlFor="user-edit-active" className="cursor-pointer font-normal">
          Pengguna aktif (menerima reminder)
        </Label>
      </div>
      <FormField
        id="user-edit-max-followups"
        label="Max follow-up"
        hint="Jumlah pengingat susulan setelah pesan utama."
      >
        <Input
          id="user-edit-max-followups"
          type="number"
          min={0}
          value={maxFollowups}
          onChange={(ev) =>
            setMaxFollowups(Number.parseInt(ev.target.value, 10) || 0)
          }
        />
      </FormField>
      <FormField
        label="Hari kerja"
        hint="Reminder otomatis tetap tidak dikirim pada hari libur nasional."
      >
        <DayOfWeekPicker
          value={dayBits}
          onChange={setDayBits}
          disabled={busy}
        />
      </FormField>
      <div className="border-t border-border pt-4">
        <Button
          type="button"
          variant="destructive"
          disabled={busy}
          onClick={() => onRequestDelete(user)}
        >
          Hapus pengguna
        </Button>
      </div>
    </FormSheet>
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
  const bulkUsers = useBulkUsers()

  async function submit() {
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const res = await bulkUsers.mutateAsync(csv)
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
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : null)}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 space-y-1 border-b border-border px-6 py-4 text-left">
          <DialogTitle>Bulk Add Pengguna (CSV)</DialogTitle>
          <DialogDescription>
            Format per baris: <code>nomor,nama</code>. Nomor diawali{' '}
            <code>0</code> atau <code>62</code>. Pengguna yang sudah ada akan
            diperbarui namanya.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <FormField id="users-bulk-csv" label="Data CSV">
            <Textarea
              id="users-bulk-csv"
              className="min-h-[160px] font-mono text-sm"
              placeholder={'08123456789,Andi\n628987654321,Budi'}
              value={csv}
              onChange={(ev) => setCsv(ev.target.value)}
              disabled={busy}
            />
          </FormField>
          {err ? (
            <p role="alert" className="text-sm text-destructive">
              {err}
            </p>
          ) : null}
          {summary ? (
            <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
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
        </div>
        <DialogFooter className="shrink-0 border-t border-border px-6 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            Tutup
          </Button>
          <Button
            type="button"
            loading={busy}
            disabled={busy || !csv.trim()}
            onClick={() => void submit()}
          >
            Proses
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
