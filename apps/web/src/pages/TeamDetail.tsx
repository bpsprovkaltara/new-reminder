import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  FormSection,
  PageHeader,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  EmptyState,
  Input,
  Label,
  useToast,
} from '@bpsprovkaltara/design-system'
import { ChevronLeft } from 'lucide-react'
import { api } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'

type TeamInfo = { id: string; name: string; member_count?: number }
type MemberRow = { phone: string; name: string }
type UserRow = { phone: string; name: string; isActive: boolean }

export function TeamDetailPage({
  id,
  goList,
}: {
  id: string
  goList: () => void
}) {
  const [team, setTeam] = useState<TeamInfo | null>(null)
  const [members, setMembers] = useState<MemberRow[]>([])
  const [allUsers, setAllUsers] = useState<UserRow[]>([])
  const [search, setSearch] = useState('')
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { toast: showToast } = useToast()

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ team?: TeamInfo; members?: MemberRow[] }>(
        `/api/v1/teams/${encodeURIComponent(id)}`,
      )
      const loadedTeam = res.team
      const loadedMembers = res.members ?? []
      if (!loadedTeam) throw new Error('team not found')
      setTeam(loadedTeam)
      setMembers(loadedMembers)
      setName(loadedTeam.name)
      setSelected(new Set(loadedMembers.map((m) => m.phone)))
    } catch (e) {
      setTeam(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void (async () => {
      try {
        const qs = new URLSearchParams({ take: '500', skip: '0' })
        const res = await api<{ users?: UserRow[] }>(`/api/v1/users?${qs}`)
        setAllUsers((res.users ?? []).filter((u) => u.isActive))
      } catch {
        setAllUsers([])
      }
    })()
  }, [])

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return allUsers
    return allUsers.filter(
      (u) =>
        u.phone.toLowerCase().includes(q) || u.name.toLowerCase().includes(q),
    )
  }, [allUsers, search])

  function toggle(phone: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(phone)) next.delete(phone)
      else next.add(phone)
      return next
    })
  }

  async function onRename(e: FormEvent) {
    e.preventDefault()
    if (!team) return
    const trimmed = name.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/v1/teams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      })
      showToast({ title: 'Nama tim diperbarui.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function onSaveMembers() {
    setBusy(true)
    setError(null)
    try {
      await api(`/api/v1/teams/${encodeURIComponent(id)}/members`, {
        method: 'PUT',
        body: JSON.stringify({ phones: Array.from(selected) }),
      })
      showToast({ title: 'Anggota tersimpan.' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const userColumns: DataTableColumn<UserRow>[] = useMemo(
    () => [
      {
        key: 'select',
        header: '',
        cell: (u) => (
          <Checkbox
            checked={selected.has(u.phone)}
            onCheckedChange={() => toggle(u.phone)}
            aria-label={`Pilih ${u.name}`}
          />
        ),
        className: 'w-12',
      },
      {
        key: 'phone',
        header: 'Nomor',
        cell: (u) => u.phone,
        className: 'font-mono text-xs',
      },
      { key: 'name', header: 'Nama', cell: (u) => u.name },
    ],
    [selected],
  )

  if (error && !team) return <p className="text-sm text-destructive">{error}</p>
  if (!team)
    return (
      <p className="text-sm text-muted-foreground">{busy ? 'Memuat…' : '—'}</p>
    )

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Tim: ${team.name}`}
        description={`ID: ${team.id} · ${members.length} anggota`}
        action={
          <RefreshButton onClick={() => void load()} busy={busy} iconOnly />
        }
      />

      <Button type="button" variant="outline" size="sm" onClick={goList}>
        <ChevronLeft className="mr-1 h-4 w-4" />
        Daftar tim
      </Button>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <FormSection
          title="Anggota"
          description="Centang user untuk masuk tim. Klik Simpan untuk menerapkan perubahan."
        >
          <div className="space-y-4">
            <Input
              placeholder="Cari nama atau nomor…"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
            />
            <div className="overflow-hidden rounded-md border">
              <div className="max-h-[420px] overflow-y-auto">
                <DataTable<UserRow>
                  dense
                  columns={userColumns}
                  rows={filteredUsers}
                  getRowKey={(u) => u.phone}
                  empty={<EmptyState title="Belum ada data." />}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                {selected.size} dipilih
              </p>
              <Button
                type="button"
                disabled={busy}
                onClick={() => void onSaveMembers()}
              >
                Simpan anggota
              </Button>
            </div>
          </div>
        </FormSection>

        <div className="space-y-4">
          <FormSection title="Pengaturan tim">
            <form className="space-y-4" onSubmit={(e) => void onRename(e)}>
              <div className="space-y-2">
                <Label>Nama tim</Label>
                <Input
                  value={name}
                  onChange={(ev) => setName(ev.target.value)}
                  required
                />
              </div>
              <Button type="submit" disabled={busy} variant="outline">
                Simpan nama
              </Button>
            </form>
          </FormSection>

          <Card>
            <CardHeader>
              <CardTitle>Anggota saat ini</CardTitle>
            </CardHeader>
            <CardContent>
              {members.length === 0 ? (
                <EmptyState title="Belum ada data." />
              ) : (
                <ul className="space-y-1 text-sm">
                  {members.map((m) => (
                    <li
                      key={m.phone}
                      className="flex items-center justify-between"
                    >
                      <span>{m.name || '(tanpa nama)'}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {m.phone}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
