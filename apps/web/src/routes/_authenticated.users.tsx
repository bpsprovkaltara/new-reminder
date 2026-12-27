import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { FilterChips } from '../components/FilterChips'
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Checkbox } from '@/components/ui/checkbox'
import { FormField } from '@/components/ui/form-field'
import { StatusBadge } from '@/components/ui/status-badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { Copy, MoreHorizontal, Plus, RefreshCw, Send, Upload } from 'lucide-react'
import { parseDaysJson } from '../api'
import { DayOfWeekPicker } from '../components/DayOfWeekPicker'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { IncrementalTablePager } from '../components/incremental-table-pager'
import { RowActionDelete, RowActionEdit } from '../components/row-actions'
import { activeTone } from '../lib/status-tone'
import { detailsFadeIn, enterFromTop, fadeIn } from '../lib/motion'
import type { MenaraAnomaly, User as SharedUser } from '@new-reminder/shared'
import {
  useBulkUsers,
  useCreateUser,
  useDeleteUser,
  useMenaraAnomalies,
  useMenaraPendingInviteCount,
  useSendActivationInvite,
  useSyncMenaraNow,
  useUpdateUser,
  useUsers,
  useUsersBulkAction,
  useWhatsappBots,
} from '../queries'
import type { UserBulkAction } from '../queries'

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
  {
    key: 'name',
    header: 'Nama',
    cell: (u) => (
      <div className="flex items-center gap-2">
        <span>{u.name}</span>
        {u.menaraPegawaiId ? (
          <StatusBadge variant="draft">Menara</StatusBadge>
        ) : null}
      </div>
    ),
  },
  {
    key: 'trust',
    header: 'Status Kontak',
    cell: (u) => (
      <StatusBadge variant={u.contactTrust === 'verified' ? 'approved' : 'pending'}>
        {u.contactTrust === 'verified' ? 'Verified contact' : 'Cold contact'}
      </StatusBadge>
    ),
  },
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

const ANOMALY_COLUMNS: DataTableColumn<MenaraAnomaly>[] = [
  {
    key: 'nip',
    header: 'NIP',
    cell: (a) => a.nip,
    className: 'font-mono text-xs',
  },
  { key: 'namaLengkap', header: 'Nama Pegawai', cell: (a) => a.namaLengkap },
  { key: 'unitKerja', header: 'Unit Kerja', cell: (a) => a.unitKerja ?? '-' },
  {
    key: 'nomorHp',
    header: 'Nomor HP Menara',
    cell: (a) => a.nomorHp ?? '-',
    className: 'font-mono text-xs',
  },
  {
    key: 'reason',
    header: 'Anomali',
    cell: (a) => (
      <StatusBadge variant={a.reason === 'phoneConflict' ? 'destructive' : 'pending'}>
        {a.reason === 'missingPhone' ? 'missingPhone' : 'phoneConflict'}
      </StatusBadge>
    ),
  },
  {
    key: 'detail',
    header: 'Keterangan',
    cell: (a) =>
      a.reason === 'phoneConflict' && a.conflictUserPhone
        ? `Konflik dengan ${a.conflictUserPhone}`
        : 'Nomor HP kosong atau tidak valid',
  },
]

const BULK_SKIP_LABELS: Record<string, string> = {
  not_found: 'tidak ditemukan',
  admin: 'admin',
  already_in_state: 'sudah dalam status itu',
  user_inactive: 'pengguna tidak aktif',
  already_verified: 'sudah terverifikasi',
  reachout_restricted: 'dibatasi WhatsApp (463)',
  menara_linked: 'tertaut Menara',
}

export function UsersPage() {
  const [selectedBotId, setSelectedBotId] = useState<string>('')
  const [q, setQ] = useState('')
  const [trustFilter, setTrustFilter] = useState<'all' | 'verified' | 'cold'>('all')
  const [pendingInviteView, setPendingInviteView] = useState(false)
  const [anomalyFilter, setAnomalyFilter] = useState<'all' | 'missingPhone' | 'phoneConflict'>('all')
  const [skip, setSkip] = useState(0)
  const take = 50
  const [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<UserRow | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [newPhone, setNewPhone] = useState('')
  const [newName, setNewName] = useState('')
  const [invitingPhone, setInvitingPhone] = useState<string | null>(null)
  const [selectedPhones, setSelectedPhones] = useState<Set<string>>(new Set())
  const [bulkDeactivateOpen, setBulkDeactivateOpen] = useState(false)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const { toast } = useToast()
  const botsQuery = useWhatsappBots()
  const bots = botsQuery.data?.bots ?? []
  const effectiveBot =
    bots.find((b) => b.id === selectedBotId) ??
    bots.find((b) => b.isPrimary) ??
    bots.at(0) ??
    null
  const effectiveBotId = effectiveBot?.id
  const activationLink = effectiveBot?.phone
    ? `https://wa.me/${effectiveBot.phone}?text=Halo`
    : null

  const search = new URLSearchParams({ take: String(take), skip: String(skip) })
  if (effectiveBotId) search.set('botId', effectiveBotId)
  if (q.trim()) search.set('q', q.trim())
  if (pendingInviteView) {
    search.set('menara', 'linked')
    search.set('active', 'true')
    search.set('trust', 'cold')
  } else if (trustFilter !== 'all') {
    search.set('trust', trustFilter)
  }
  const usersQuery = useUsers(search.toString())
  const pendingInviteQuery = useMenaraPendingInviteCount(effectiveBotId)
  const anomaliesQuery = useMenaraAnomalies(
    anomalyFilter === 'all' ? undefined : anomalyFilter,
  )
  const createUser = useCreateUser()
  const deleteUser = useDeleteUser(deleteTarget?.phone ?? '')
  const bulkAction = useUsersBulkAction()
  const syncMenara = useSyncMenaraNow()
  const sendInvite = useSendActivationInvite()
  const users = usersQuery.data ?? []
  const pendingInviteCount = pendingInviteQuery.data?.count ?? 0
  const anomalies = anomaliesQuery.data?.anomalies ?? []
  const anomalyCounts = anomaliesQuery.data?.counts ?? { missingPhone: 0, phoneConflict: 0 }
  const totalAnomalies = anomalyCounts.missingPhone + anomalyCounts.phoneConflict
  const listBusy = usersQuery.isFetching
  const loadError = error ?? usersQuery.error?.message ?? null

  function replaceSelection(next: Set<string>) {
    setSelectedPhones((prev) => {
      if (prev.size === next.size && [...prev].every((key) => next.has(key))) {
        return prev
      }
      return next
    })
  }

  useEffect(() => {
    replaceSelection(new Set())
  }, [skip, q, trustFilter, pendingInviteView, anomalyFilter, effectiveBotId])

  async function onSyncMenaraNow() {
    setError(null)
    try {
      const res = await syncMenara.mutateAsync()
      toast({
        title: 'Sinkronisasi Menara selesai.',
        description: `${res.summary?.roster ?? 0} pegawai diproses.`,
      })
      await Promise.all([
        usersQuery.refetch(),
        anomaliesQuery.refetch(),
        pendingInviteQuery.refetch(),
      ])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function onSendActivationInvite(user: UserRow) {
    setError(null)
    setInvitingPhone(user.phone)
    try {
      await sendInvite.mutateAsync(
        effectiveBotId ? { phone: user.phone, botId: effectiveBotId } : user.phone,
      )
      toast({
        title: 'Undangan aktivasi diantrikan.',
        description: `Pesan sambutan & vCard akan dikirim ke ${user.name} (${user.phone})${effectiveBot ? ` melalui ${effectiveBot.name}` : ''}.`,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setInvitingPhone(null)
    }
  }

  async function onCopyActivationLink() {
    if (!activationLink) return
    try {
      await navigator.clipboard.writeText(activationLink)
      toast({
        title: 'Link aktivasi disalin.',
        description: activationLink,
      })
    } catch {
      toast({
        title: 'Link aktivasi',
        description: activationLink,
      })
    }
  }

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

  async function runBulkAction(action: UserBulkAction) {
    const phones = Array.from(selectedPhones)
    if (phones.length === 0) return
    setError(null)
    try {
      const result = await bulkAction.mutateAsync({
        action,
        phones,
        ...(action === 'invite' && effectiveBotId ? { botId: effectiveBotId } : {}),
      })
      const skippedLabel =
        result.skipped.length === 0
          ? undefined
          : result.skipped
              .map((row) => row.reason)
              .reduce<Record<string, number>>((acc, reason) => {
                acc[reason] = (acc[reason] ?? 0) + 1
                return acc
              }, {})
      toast({
        title: `${result.succeeded.length} berhasil, ${result.skipped.length} dilewati`,
        description: skippedLabel
          ? Object.entries(skippedLabel)
              .map(([reason, count]) => `${BULK_SKIP_LABELS[reason] ?? reason}: ${count}`)
              .join(', ')
          : undefined,
      })
      setSelectedPhones(new Set())
      setBulkDeactivateOpen(false)
      setBulkDeleteOpen(false)
      await Promise.all([usersQuery.refetch(), pendingInviteQuery.refetch()])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const hasFilters = q !== '' || trustFilter !== 'all' || pendingInviteView

  function resetFilters() {
    setQ('')
    setTrustFilter('all')
    setPendingInviteView(false)
    setSkip(0)
  }

  function showPendingInviteUsers() {
    setPendingInviteView(true)
    setTrustFilter('cold')
    setSkip(0)
    replaceSelection(new Set())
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
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={syncMenara.isPending}
              onClick={() => void onSyncMenaraNow()}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              {syncMenara.isPending ? 'Menyinkronkan...' : 'Sync Menara Now'}
            </Button>
            <Popover open={moreOpen} onOpenChange={setMoreOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Lainnya"
                >
                  <MoreHorizontal className="mr-2 h-4 w-4" />
                  Lainnya
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-72 space-y-1 p-2"
                onOpenAutoFocus={(event) => event.preventDefault()}
              >
                <p className="px-2 py-1.5 text-xs leading-5 text-muted-foreground">
                  Untuk akun di luar Menara (layanan/uji). Pegawai dibuat
                  otomatis dari sinkronisasi Menara.
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={() => {
                    setMoreOpen(false)
                    setSheetOpen(true)
                  }}
                >
                  <Plus className="mr-2 h-4 w-4" />
                  Tambah pengguna manual
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={() => {
                    setMoreOpen(false)
                    setBulkOpen(true)
                  }}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Impor CSV
                </Button>
              </PopoverContent>
            </Popover>
            <FormSheet
              open={sheetOpen}
              onOpenChange={handleSheetOpenChange}
              title="Tambah user baru"
              description="Untuk akun di luar Menara (layanan/uji). Pegawai dibuat otomatis dari sinkronisasi Menara. Nomor WhatsApp tanpa tanda +. Role default: user."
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

      {loadError && !sheetOpen && !edit ? (
        <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
          {loadError}
        </p>
      ) : null}

      <Tabs defaultValue="users" className="space-y-4">
        <TabsList>
          <TabsTrigger value="users">Daftar Pengguna</TabsTrigger>
          <TabsTrigger value="anomalies">
            Anomali Menara ({totalAnomalies})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users" className="space-y-4">
          {bots.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3">
              <div className="flex flex-wrap items-center gap-3">
                <Label htmlFor="users-bot-select" className="text-xs font-medium text-muted-foreground">
                  Akun WhatsApp
                </Label>
                <Select
                  value={effectiveBotId ?? ''}
                  onValueChange={(value) => {
                    setSelectedBotId(value)
                    setSkip(0)
                  }}
                >
                  <SelectTrigger id="users-bot-select" className="w-64" aria-label="Pilih akun WhatsApp">
                    <SelectValue placeholder="Pilih bot WhatsApp" />
                  </SelectTrigger>
                  <SelectContent>
                    {bots.map((bot) => (
                      <SelectItem key={bot.id} value={bot.id}>
                        {bot.name}
                        {bot.phone ? ` (${bot.phone})` : ''}
                        {bot.isPrimary ? ' · Utama' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {activationLink ? (
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-muted px-2 py-1 font-mono text-xs">
                    {activationLink}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void onCopyActivationLink()}
                  >
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                    Salin link aktivasi
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {pendingInviteCount > 0 ? (
            <Alert variant="warning">
              <AlertTitle>
                {pendingInviteCount} pengguna Menara belum Verified dan belum bisa menerima reminder terjadwal.
              </AlertTitle>
              <AlertDescription>
                <Button
                  type="button"
                  size="sm"
                  className="mt-2"
                  onClick={showPendingInviteUsers}
                >
                  Tampilkan
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          <FilterBar
            variant="surface"
            columns={2}
            onReset={hasFilters ? resetFilters : undefined}
            aria-label="Filter pengguna"
            filters={[
              {
                type: 'search',
                id: 'users-search',
                label: 'Cari nama / nomor',
                value: q,
                onChange: (v) => {
                  setQ(v)
                  setSkip(0)
                },
                placeholder: 'Opsional',
              },
            ]}
          >
            <FilterChips
              label="Status kontak"
              value={trustFilter}
              onChange={(v) => {
                setPendingInviteView(false)
                setTrustFilter(v as 'all' | 'verified' | 'cold')
                setSkip(0)
              }}
              options={[
                { value: 'all', label: 'Semua' },
                { value: 'verified', label: 'Verified contact' },
                { value: 'cold', label: 'Cold contact' },
              ]}
            />
          </FilterBar>

          {selectedPhones.size > 0 ? (
            <div
              role="region"
              aria-label="Aksi massal"
              className={`flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 ${enterFromTop}`}
            >
              <p className="text-sm">{selectedPhones.size} dipilih</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkAction.isPending}
                  onClick={() => void runBulkAction('activate')}
                >
                  Aktifkan
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkAction.isPending}
                  onClick={() => setBulkDeactivateOpen(true)}
                >
                  Nonaktifkan
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkAction.isPending}
                  onClick={() => void runBulkAction('invite')}
                >
                  Kirim ulang undangan
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={bulkAction.isPending}
                  onClick={() => setBulkDeleteOpen(true)}
                >
                  Hapus
                </Button>
              </div>
            </div>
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
                  getRowLabel={(u) => u.name}
                  selectedKeys={selectedPhones}
                  onSelectedKeysChange={replaceSelection}
                  rowActions={(u) => (
                    <>
                      {u.contactTrust === 'cold' && u.isActive ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={invitingPhone === u.phone}
                          onClick={() => void onSendActivationInvite(u)}
                        >
                          <Send className="mr-1.5 h-3.5 w-3.5" />
                          {invitingPhone === u.phone
                            ? 'Mengirim...'
                            : 'Send Activation Invite'}
                        </Button>
                      ) : null}
                      <RowActionEdit onClick={() => setEdit(u)} />
                      {!u.menaraPegawaiId ? (
                        <RowActionDelete onClick={() => setDeleteTarget(u)} />
                      ) : null}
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
        </TabsContent>

        <TabsContent value="anomalies" className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={anomalyFilter === 'all' ? 'default' : 'outline'}
              onClick={() => setAnomalyFilter('all')}
            >
              Semua ({totalAnomalies})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={anomalyFilter === 'missingPhone' ? 'default' : 'outline'}
              onClick={() => setAnomalyFilter('missingPhone')}
            >
              missingPhone ({anomalyCounts.missingPhone})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={anomalyFilter === 'phoneConflict' ? 'default' : 'outline'}
              onClick={() => setAnomalyFilter('phoneConflict')}
            >
              phoneConflict ({anomalyCounts.phoneConflict})
            </Button>
          </div>

          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <DataStatePanel
                state={anomaliesQuery.isLoading ? 'loading' : 'ready'}
                title=""
              >
                <DataTable<MenaraAnomaly>
                  columns={ANOMALY_COLUMNS}
                  rows={anomalies}
                  loading={anomaliesQuery.isFetching}
                  getRowKey={(a) => a.id}
                />
              </DataStatePanel>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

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
        open={bulkDeactivateOpen}
        title="Nonaktifkan pengguna terpilih?"
        description={
          <>
            {selectedPhones.size} pengguna akan dinonaktifkan. Admin dilewati.
            {error ? <p className="mt-2 text-destructive">{error}</p> : null}
          </>
        }
        confirmLabel="Nonaktifkan"
        variant="destructive"
        busy={bulkAction.isPending}
        showReason={false}
        onConfirm={() => runBulkAction('deactivate')}
        onCancel={() =>
          !bulkAction.isPending ? setBulkDeactivateOpen(false) : undefined
        }
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        title="Hapus pengguna terpilih?"
        description={
          <>
            {selectedPhones.size} pengguna akan dihapus permanen. Admin dan
            pengguna tertaut Menara dilewati.
            {error ? <p className="mt-2 text-destructive">{error}</p> : null}
          </>
        }
        confirmLabel="Hapus"
        variant="destructive"
        busy={bulkAction.isPending}
        showReason={false}
        onConfirm={() => runBulkAction('delete')}
        onCancel={() =>
          !bulkAction.isPending ? setBulkDeleteOpen(false) : undefined
        }
      />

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

  const isMenaraManaged = Boolean(user.menaraPegawaiId)

  async function save(e: FormEvent) {
    e.preventDefault()
    setErr(null)
    try {
      await updateUser.mutateAsync({
        ...(isMenaraManaged ? {} : { name }),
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
      description={
        isMenaraManaged
          ? 'Nama dan nomor telepon dikelola oleh Menara (baca-saja). Gunakan status aktif untuk menonaktifkan pengguna.'
          : 'Perbarui profil, hari kerja, dan status pengguna.'
      }
      error={err}
      busy={busy}
      submitLabel="Simpan"
      onSubmit={(e) => void save(e)}
    >
      <FormField
        id="user-edit-name"
        label="Nama"
        hint={isMenaraManaged ? 'Dikelola oleh Menara (tidak dapat diubah lokal).' : undefined}
      >
        <Input
          id="user-edit-name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          disabled={isMenaraManaged}
          required
        />
      </FormField>
      <FormField
        id="user-edit-phone"
        label="Nomor"
        hint={
          isMenaraManaged
            ? 'Dikelola oleh Menara (tidak dapat diubah lokal).'
            : 'Nomor adalah kunci utama dan tidak dapat diubah.'
        }
      >
        <Input
          id="user-edit-phone"
          value={user.phone}
          readOnly
          disabled
          autoComplete="off"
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
      {isMenaraManaged ? (
        <p className="border-t border-border pt-4 text-xs text-muted-foreground">
          Pengguna yang terhubung dengan Menara tidak dapat dihapus permanen. Nonaktifkan kotak centang Aktif di atas untuk menghentikan pengingat.
        </p>
      ) : (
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
      )}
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
            <p role="alert" className={`text-sm text-destructive ${fadeIn}`}>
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
                <details className={detailsFadeIn}>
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
                <details className={detailsFadeIn}>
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
