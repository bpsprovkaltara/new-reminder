import { useState } from 'react'
import type { FormEvent } from 'react'
import type {
  WhatsappBotAdminState,
  WhatsappBotConnectionState,
  WhatsappBotSummary,
} from '@new-reminder/shared'
import { Button } from '@/components/ui/button'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FormField } from '@/components/ui/form-field'
import { FormSection } from '@/components/ui/form-section'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { FormSheet } from '@/components/form-sheet'
import { useToast } from '@/hooks/use-toast'
import { Pencil } from 'lucide-react'
import { DataTable } from './data-table'
import type { DataTableColumn } from './data-table'
import { RefreshButton } from './RefreshButton'
import { useRenameWhatsappBot, useWhatsappBots } from '../queries'

export function botAdminStateMeta(state: WhatsappBotAdminState): {
  label: string
  tone: 'approved' | 'pending' | 'draft'
} {
  if (state === 'active') return { label: 'Aktif', tone: 'approved' }
  if (state === 'pending_pairing') return { label: 'Menunggu Pairing', tone: 'pending' }
  return { label: 'Nonaktif', tone: 'draft' }
}

export function botConnectionStateMeta(state: WhatsappBotConnectionState): {
  label: string
  tone: 'approved' | 'pending' | 'destructive' | 'draft'
} {
  switch (state) {
    case 'ready':
      return { label: 'Tersambung', tone: 'approved' }
    case 'qr':
      return { label: 'Menunggu QR', tone: 'pending' }
    case 'pairing':
      return { label: 'Menunggu Pairing', tone: 'pending' }
    case 'connecting':
      return { label: 'Menyambungkan', tone: 'pending' }
    case 'logged_out':
      return { label: 'Logout', tone: 'destructive' }
    case 'exhausted':
      return { label: 'Terputus (Cooldown)', tone: 'destructive' }
    case 'disabled':
      return { label: 'Dihentikan', tone: 'draft' }
    case 'unreachable':
    default:
      return { label: 'Tidak terjangkau', tone: 'destructive' }
  }
}

export function WhatsappBotsSection() {
  const { toast: showToast } = useToast()
  const botsQuery = useWhatsappBots()
  const renameBot = useRenameWhatsappBot()

  const [renameTarget, setRenameTarget] = useState<WhatsappBotSummary | null>(null)
  const [nextName, setNextName] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  const bots = botsQuery.data?.bots ?? []

  function openRename(bot: WhatsappBotSummary) {
    setRenameTarget(bot)
    setNextName(bot.name)
    setFormError(null)
  }

  async function onSubmitRename(e: FormEvent) {
    e.preventDefault()
    if (!renameTarget) return
    const trimmed = nextName.trim()
    if (!trimmed || trimmed.length > 80) {
      setFormError('Nama bot wajib diisi (maksimal 80 karakter).')
      return
    }
    setFormError(null)
    try {
      await renameBot.mutateAsync({ id: renameTarget.id, name: trimmed })
      showToast({ title: 'Nama akun WhatsApp berhasil diperbarui.' })
      setRenameTarget(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const columns: DataTableColumn<WhatsappBotSummary>[] = [
    {
      key: 'name',
      header: 'Nama Bot',
      cell: (bot) => (
        <div className="flex items-center gap-2">
          <span className="font-medium">{bot.name}</span>
          {bot.isPrimary ? <StatusBadge variant="approved">Utama</StatusBadge> : null}
        </div>
      ),
    },
    {
      key: 'phone',
      header: 'Nomor WhatsApp',
      cell: (bot) =>
        bot.phone ? (
          <span className="font-mono text-xs">{bot.phone}</span>
        ) : (
          <span className="text-xs text-muted-foreground">Belum dipasangkan</span>
        ),
    },
    {
      key: 'adminState',
      header: 'Status Administratif',
      cell: (bot) => {
        const meta = botAdminStateMeta(bot.adminState)
        return <StatusBadge variant={meta.tone}>{meta.label}</StatusBadge>
      },
    },
    {
      key: 'connectionState',
      header: 'Status Koneksi',
      cell: (bot) => {
        const meta = botConnectionStateMeta(bot.connectionState)
        return <StatusBadge variant={meta.tone}>{meta.label}</StatusBadge>
      },
    },
    {
      key: 'actions',
      header: 'Aksi',
      cell: (bot) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => openRename(bot)}
        >
          <Pencil className="mr-1.5 h-3.5 w-3.5" />
          Ubah Nama
        </Button>
      ),
    },
  ]

  return (
    <FormSection
      title="Akun WhatsApp"
      description="Pantau identitas pengirim, status administratif (aktif/nonaktif), dan status koneksi WhatsApp secara terpisah."
    >
      <div className="flex items-center justify-end">
        <RefreshButton
          busy={botsQuery.isFetching}
          onClick={() => void botsQuery.refetch()}
        />
      </div>

      <DataStatePanel
        state={
          botsQuery.isLoading && bots.length === 0
            ? 'loading'
            : botsQuery.isError
              ? 'error'
              : 'ready'
        }
        title={botsQuery.isError ? 'Gagal memuat daftar akun WhatsApp' : ''}
        description={botsQuery.error?.message}
      >
        <DataTable
          rows={bots}
          columns={columns}
          getRowKey={(bot) => bot.id}
        />
      </DataStatePanel>

      <FormSheet
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setRenameTarget(null)
            setFormError(null)
          }
        }}
        title="Ubah Nama Akun WhatsApp"
        description="Mengubah nama tampilan tidak memengaruhi nomor, sesi, atau riwayat pengiriman akun ini."
        error={formError}
        submitLabel={renameBot.isPending ? 'Menyimpan...' : 'Simpan Nama'}
        onSubmit={(e) => void onSubmitRename(e)}
      >
        <FormField
          id="whatsapp-bot-name"
          label="Nama tampilan bot"
          hint="Contoh: Bot Absensi, Bot Pelaporan (maksimal 80 karakter)."
        >
          <Input
            id="whatsapp-bot-name"
            value={nextName}
            onChange={(ev) => setNextName(ev.target.value)}
            maxLength={80}
            required
          />
        </FormField>
      </FormSheet>
    </FormSection>
  )
}
