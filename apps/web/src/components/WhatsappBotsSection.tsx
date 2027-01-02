import { useState } from 'react'
import type { FormEvent } from 'react'
import type {
  WhatsappBotAdminState,
  WhatsappBotConnectionState,
  WhatsappBotSummary,
} from '@new-reminder/shared'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FormField } from '@/components/ui/form-field'
import { FormSection } from '@/components/ui/form-section'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { FormSheet } from '@/components/form-sheet'
import { useToast } from '@/hooks/use-toast'
import { Pencil, Plus, QrCode, RefreshCw } from 'lucide-react'
import { DataTable } from './data-table'
import type { DataTableColumn } from './data-table'
import { RefreshButton } from './RefreshButton'
import {
  useCreateWhatsappBot,
  useReconnectWhatsappBot,
  useRenameWhatsappBot,
  useSetPrimaryWhatsappBot,
  useToggleWhatsappBot,
  useWhatsappBotQr,
  useWhatsappBots,
} from '../queries'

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
  const createBot = useCreateWhatsappBot()
  const renameBot = useRenameWhatsappBot()
  const toggleBot = useToggleWhatsappBot()
  const setPrimaryBot = useSetPrimaryWhatsappBot()
  const reconnectBot = useReconnectWhatsappBot()

  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)

  const [renameTarget, setRenameTarget] = useState<WhatsappBotSummary | null>(null)
  const [nextName, setNextName] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)

  const bots = botsQuery.data?.bots ?? []
  const selectedBot = bots.find((b) => b.id === selectedBotId) ?? null
  const qrQuery = useWhatsappBotQr(selectedBotId)
  // Stale-response guard: never render QR or pairing code unless its botId matches the active selection.
  const activeQrData =
    selectedBotId && qrQuery.data?.botId === selectedBotId ? qrQuery.data : null

  function openRename(bot: WhatsappBotSummary) {
    setRenameTarget(bot)
    setNextName(bot.name)
    setFormError(null)
  }

  async function onSubmitCreate(e: FormEvent) {
    e.preventDefault()
    const trimmed = createName.trim()
    if (!trimmed || trimmed.length > 80) {
      setCreateError('Nama bot wajib diisi (maksimal 80 karakter).')
      return
    }
    setCreateError(null)
    try {
      const created = await createBot.mutateAsync({ name: trimmed })
      showToast({ title: `Akun "${created.bot.name}" ditambahkan.` })
      setCreateName('')
      setCreateOpen(false)
      setSelectedBotId(created.bot.id)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    }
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

  async function onToggleEnabled(bot: WhatsappBotSummary) {
    const nextEnabled = bot.adminState !== 'active'
    try {
      await toggleBot.mutateAsync({ id: bot.id, enabled: nextEnabled })
      showToast({
        title: nextEnabled
          ? `${bot.name} diaktifkan kembali.`
          : `${bot.name} dinonaktifkan.`,
      })
    } catch (err) {
      showToast({
        title: `Gagal mengubah status ${bot.name}`,
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function onSetPrimary(bot: WhatsappBotSummary) {
    try {
      await setPrimaryBot.mutateAsync(bot.id)
      showToast({ title: `${bot.name} ditetapkan sebagai bot utama.` })
    } catch (err) {
      showToast({
        title: `Gagal menetapkan ${bot.name} sebagai bot utama`,
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function onReconnect(bot: WhatsappBotSummary) {
    setSelectedBotId(bot.id)
    try {
      await reconnectBot.mutateAsync(bot.id)
      showToast({ title: `Koneksi ulang dimulai untuk ${bot.name}.` })
    } catch (err) {
      showToast({
        title: `Gagal menyambungkan ulang ${bot.name}`,
        description: err instanceof Error ? err.message : String(err),
      })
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
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant={selectedBotId === bot.id ? 'default' : 'outline'}
            size="sm"
            onClick={() => setSelectedBotId(bot.id)}
          >
            <QrCode className="mr-1.5 h-3.5 w-3.5" />
            Pairing
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={bot.adminState === 'disabled' || reconnectBot.isPending}
            onClick={() => void onReconnect(bot)}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Sambungkan Ulang
          </Button>
          {bot.adminState === 'active' && !bot.isPrimary ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={setPrimaryBot.isPending}
              onClick={() => void onSetPrimary(bot)}
            >
              Jadikan Utama
            </Button>
          ) : null}
          {bot.adminState !== 'pending_pairing' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={toggleBot.isPending}
              onClick={() => void onToggleEnabled(bot)}
            >
              {bot.adminState === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openRename(bot)}
          >
            <Pencil className="mr-1.5 h-3.5 w-3.5" />
            Ubah Nama
          </Button>
        </div>
      ),
    },
  ]

  return (
    <FormSection
      title="Akun WhatsApp"
      description="Kelola akun WhatsApp pengirim, pantau status administratif dan koneksi secara terpisah, serta pasangkan atau sambungkan ulang tiap bot secara independen."
    >
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setCreateName('')
            setCreateError(null)
            setCreateOpen(true)
          }}
        >
          <Plus className="mr-1.5 h-4 w-4" />
          Tambah Bot
        </Button>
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
        <DataTable rows={bots} columns={columns} getRowKey={(bot) => bot.id} />
      </DataStatePanel>

      {selectedBot ? (
        <Card data-testid="bot-pairing-panel">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Pairing & Koneksi: {selectedBot.name}
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              {selectedBot.phone ?? 'Belum dipasangkan'} ·{' '}
              {botConnectionStateMeta(selectedBot.connectionState).label}
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {!activeQrData ? (
              <p className="text-sm text-muted-foreground">
                Memuat status pairing untuk {selectedBot.name}…
              </p>
            ) : activeQrData.connected ? (
              <p className="text-sm font-medium text-success">
                {selectedBot.name} tersambung.
              </p>
            ) : activeQrData.pairing?.code ? (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">
                  Kode pairing untuk {selectedBot.name}:
                </p>
                <p
                  className="font-mono text-lg font-semibold tracking-wider"
                  data-testid="bot-pairing-code"
                >
                  {activeQrData.pairing.code}
                </p>
              </div>
            ) : activeQrData.dataUrl ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Scan QR untuk menghubungkan {selectedBot.name}:
                </p>
                <img
                  src={activeQrData.dataUrl}
                  alt={`Kode QR ${selectedBot.name}`}
                  className="h-48 w-48 rounded-md border border-border bg-background p-2"
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Menunggu QR untuk {selectedBot.name}… Klik &ldquo;Sambungkan Ulang&rdquo; untuk memulai pairing.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      <FormSheet
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) setCreateError(null)
        }}
        title="Tambah Akun WhatsApp"
        description="Akun baru dimulai dalam status Menunggu Pairing dan belum dapat mengirim pesan hingga nomor WhatsApp terverifikasi."
        error={createError}
        submitLabel={createBot.isPending ? 'Menyimpan...' : 'Tambah Bot'}
        onSubmit={(e) => void onSubmitCreate(e)}
      >
        <FormField
          id="whatsapp-bot-create-name"
          label="Nama akun baru"
          hint="Contoh: Bot Pelaporan, Bot Survei (maksimal 80 karakter)."
        >
          <Input
            id="whatsapp-bot-create-name"
            value={createName}
            onChange={(ev) => setCreateName(ev.target.value)}
            maxLength={80}
            required
          />
        </FormField>
      </FormSheet>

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
