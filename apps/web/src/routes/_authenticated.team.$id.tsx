import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { FormSection } from '@/components/ui/form-section'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/patterns/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/hooks/use-toast'
import { ChevronLeft } from 'lucide-react'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import type { User } from '@new-reminder/shared'
import {
  useSaveTeamMembers,
  useTeamDetail,
  useUpdateTeam,
  useUsers,
} from '../queries'

export const Route = createFileRoute('/_authenticated/team/$id')({
  staticData: {
    label: 'Detail Tim',
    parentTo: '/teams',
    parentLabel: 'Tim Kerja',
  },
  component: TeamDetailPage,
})

type TeamInfo = { id: string; name: string; member_count?: number }
type MemberRow = { phone: string; name: string }
type UserRow = Pick<User, 'phone' | 'name' | 'isActive'>

export function TeamDetailPage() {
  const { id } = Route.useParams()
  const navigate = useNavigate()
  const goList = () => void navigate({ to: '/teams' })
  const [search, setSearch] = useState('')
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const { toast: showToast } = useToast()
  const teamQuery = useTeamDetail<{ team?: TeamInfo; members?: MemberRow[] }>(id)
  const usersQuery = useUsers('take=500&skip=0')
  const updateTeam = useUpdateTeam(id)
  const saveTeamMembers = useSaveTeamMembers(id)
  const team = teamQuery.data?.team ?? null
  const members = teamQuery.data?.members ?? []
  const allUsers = (usersQuery.data ?? []).filter((user) => user.isActive)
  const busy =
    teamQuery.isFetching || updateTeam.isPending || saveTeamMembers.isPending

  useEffect(() => {
    if (team) {
      setName(team.name)
      setSelected(new Set(members.map((member) => member.phone)))
    }
  }, [members, team])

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
    setError(null)
    try {
      await updateTeam.mutateAsync({ name: trimmed })
      showToast({ title: 'Nama tim diperbarui.' })
      await teamQuery.refetch()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function onSaveMembers() {
    setError(null)
    try {
      await saveTeamMembers.mutateAsync(Array.from(selected))
      showToast({ title: 'Anggota tersimpan.' })
      await teamQuery.refetch()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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

  const loadError = error ?? teamQuery.error?.message ?? null
  if (loadError && !team)
    return <p className="text-sm text-destructive">{loadError}</p>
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
          <RefreshButton
            onClick={() => void teamQuery.refetch()}
            busy={busy}
            iconOnly
          />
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
