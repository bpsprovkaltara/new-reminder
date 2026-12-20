import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { FormField } from '@/components/ui/form-field'
import { FormSection } from '@/components/ui/form-section'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PageHeader } from '@/components/ui/page-header'
import { Separator } from '@/components/ui/separator'
import { StatusBadge } from '@/components/ui/status-badge'
import { TablePagination } from '@/components/ui/table-pagination'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FormSheet } from '@/components/form-sheet'
import { useToast } from '@/hooks/use-toast'
import { Check, Copy, Plus, RefreshCw } from 'lucide-react'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import {
  useApiKeys,
  useCreateApiKey,
  useOperationalSettings,
  useRevokeApiKey,
  useSyncHolidaysNow,
  useSyncMenaraNow,
  useUpdateOperationalSettings,
} from '../queries'
import type { OperationalSettingsResponse } from '../queries'

const PAGE_SIZE = 10

type KeyRow = {
  id: string
  name: string
  keyPrefix: string
  scopes: unknown
  createdAt: string
}

type ReportMode = 'off' | 'daily' | 'interval_hours'

export const Route = createFileRoute('/_authenticated/settings')({
  staticData: { label: 'Pengaturan' },
  beforeLoad: ({ context }) => {
    if (context.me.kind !== 'admin') throw redirect({ to: '/' })
  },
  component: SettingsPage,
})

function UpcomingTabPanel({
  title,
  description,
}: {
  title: string
  description: string
}) {
  return (
    <FormSection
      title={title}
      description={description}
      action={<StatusBadge variant="draft">Segera hadir</StatusBadge>}
    >
      <p className="text-sm text-muted-foreground">
        Pengaturan untuk bagian ini sedang disiapkan dan akan aktif pada
        pembaruan berikutnya tanpa memerlukan perubahan variabel lingkungan.
      </p>
    </FormSection>
  )
}

function BotHealthTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const { toast: showToast } = useToast()
  const updateSettings = useUpdateOperationalSettings()

  const [reportMode, setReportMode] = useState<ReportMode>('daily')
  const [reportTime, setReportTime] = useState('06:00')
  const [reportIntervalHours, setReportIntervalHours] = useState('6')
  const [minOutageMinutes, setMinOutageMinutes] = useState('30')
  const [failureCooldownMinutes, setFailureCooldownMinutes] = useState('10')
  const [alertWebhookUrl, setAlertWebhookUrl] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setReportMode(data.settings['botHealth.reportMode'])
    setReportTime(data.settings['botHealth.reportTime'])
    setReportIntervalHours(String(data.settings['botHealth.reportIntervalHours']))
    setMinOutageMinutes(String(data.settings['botHealth.minOutageMinutes']))
    setFailureCooldownMinutes(
      String(data.settings['botHealth.failureAlertCooldownMinutes']),
    )
  }, [data])

  const webhookMeta = data?.secrets['botHealth.alertWebhookUrl']

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const intervalNum = Number(reportIntervalHours)
    const outageNum = Number(minOutageMinutes)
    const cooldownNum = Number(failureCooldownMinutes)
    if (!Number.isInteger(intervalNum) || intervalNum < 1 || intervalNum > 24) {
      setFormError('Interval laporan harus bilangan bulat antara 1 dan 24 jam.')
      return
    }
    if (!Number.isInteger(outageNum) || outageNum < 0 || outageNum > 1440) {
      setFormError('Ambang gangguan harus bilangan bulat antara 0 dan 1440 menit.')
      return
    }
    if (!Number.isInteger(cooldownNum) || cooldownNum < 0 || cooldownNum > 1440) {
      setFormError('Cooldown alert harus bilangan bulat antara 0 dan 1440 menit.')
      return
    }

    const patch: Record<string, unknown> = {
      'botHealth.reportMode': reportMode,
      'botHealth.reportTime': reportTime,
      'botHealth.reportIntervalHours': intervalNum,
      'botHealth.minOutageMinutes': outageNum,
      'botHealth.failureAlertCooldownMinutes': cooldownNum,
    }
    if (alertWebhookUrl.trim()) {
      patch['botHealth.alertWebhookUrl'] = alertWebhookUrl.trim()
    }

    try {
      await updateSettings.mutateAsync(patch)
      setAlertWebhookUrl('')
      showToast({ title: 'Pengaturan kesehatan bot tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function clearWebhook() {
    setFormError(null)
    try {
      await updateSettings.mutateAsync({ 'botHealth.alertWebhookUrl': '' })
      setAlertWebhookUrl('')
      showToast({ title: 'Webhook alert operator dihapus.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-6">
        <FormSection
          title="Laporan Kesehatan Bot & Alert Admin"
          description="Atur jadwal laporan kesehatan melalui worker queue dan ambang notifikasi pemulihan koneksi WhatsApp secara langsung."
        >
          {formError ? (
            <p className="text-sm text-destructive" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="bot-health-mode"
              label="Mode laporan kesehatan"
              hint="Dikirim melalui antrean worker agar andal pada deployment split-role."
            >
              <select
                id="bot-health-mode"
                value={reportMode}
                onChange={(ev) => setReportMode(ev.target.value as ReportMode)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="off">Nonaktif (off)</option>
                <option value="daily">Harian (daily)</option>
                <option value="interval_hours">Berkala per N jam (interval_hours)</option>
              </select>
            </FormField>

            {reportMode === 'daily' ? (
              <FormField
                id="bot-health-time"
                label="Jam laporan harian"
                hint="Format 24 jam (HH:MM), default 06:00."
              >
                <Input
                  id="bot-health-time"
                  type="time"
                  value={reportTime}
                  onChange={(ev) => setReportTime(ev.target.value)}
                  required
                />
              </FormField>
            ) : null}

            {reportMode === 'interval_hours' ? (
              <FormField
                id="bot-health-interval"
                label="Interval laporan (jam)"
                hint="Rentang 1–24 jam sejak pukul 00:00."
              >
                <Input
                  id="bot-health-interval"
                  type="number"
                  min={1}
                  max={24}
                  value={reportIntervalHours}
                  onChange={(ev) => setReportIntervalHours(ev.target.value)}
                  required
                />
              </FormField>
            ) : null}

            <FormField
              id="bot-health-min-outage"
              label="Ambang gangguan minimum (menit)"
              hint="Rekoneksi rutin tetap senyap. Isi 0 untuk menonaktifkan notifikasi pemulihan."
            >
              <Input
                id="bot-health-min-outage"
                type="number"
                min={0}
                max={1440}
                value={minOutageMinutes}
                onChange={(ev) => setMinOutageMinutes(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="bot-health-failure-cooldown"
              label="Cooldown alert kegagalan pengiriman (menit)"
              hint="Batas jeda minimal antar alert kegagalan ke admin."
            >
              <Input
                id="bot-health-failure-cooldown"
                type="number"
                min={0}
                max={1440}
                value={failureCooldownMinutes}
                onChange={(ev) => setFailureCooldownMinutes(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <Separator />

          <FormField
            id="bot-health-alert-webhook"
            label="Webhook alert operator eksternal (opsional)"
            hint="Write-only dan divalidasi SSRF. Biarkan kosong untuk mempertahankan URL saat ini."
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <StatusBadge variant={webhookMeta?.configured ? 'approved' : 'draft'}>
                  {webhookMeta?.configured ? 'Terkonfigurasi' : 'Belum dikonfigurasi'}
                </StatusBadge>
                {webhookMeta?.configured && webhookMeta.hint ? (
                  <span className="font-mono">{webhookMeta.hint}</span>
                ) : null}
                {webhookMeta?.configured ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={updateSettings.isPending}
                    onClick={() => void clearWebhook()}
                  >
                    Hapus webhook
                  </Button>
                ) : null}
              </div>
              <Input
                id="bot-health-alert-webhook"
                type="url"
                placeholder="https://hooks.example.com/..."
                value={alertWebhookUrl}
                onChange={(ev) => setAlertWebhookUrl(ev.target.value)}
              />
            </div>
          </FormField>

          <div className="flex justify-end">
            <Button type="submit" disabled={updateSettings.isPending}>
              {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Pengaturan'}
            </Button>
          </div>
        </FormSection>
      </form>
    </DataStatePanel>
  )
}

function ExternalSyncTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const { toast: showToast } = useToast()
  const updateSettings = useUpdateOperationalSettings()
  const syncHolidays = useSyncHolidaysNow()
  const syncMenara = useSyncMenaraNow()

  const [holidayEnabled, setHolidayEnabled] = useState(false)
  const [holidayTime, setHolidayTime] = useState('03:00')
  const [menaraAuthorityEnabled, setMenaraAuthorityEnabled] = useState(true)
  const [menaraSyncInterval, setMenaraSyncInterval] = useState('15')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setHolidayEnabled(data.settings['externalSync.holidaySyncEnabled'])
    setHolidayTime(data.settings['externalSync.holidaySyncTime'])
    setMenaraAuthorityEnabled(
      data.settings['externalSync.menaraAuthorityEnabled'] ?? true,
    )
    setMenaraSyncInterval(
      String(data.settings['externalSync.menaraSyncIntervalMinutes'] ?? 15),
    )
  }, [data])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const intervalNum = Number(menaraSyncInterval)
    if (!Number.isInteger(intervalNum) || intervalNum < 1 || intervalNum > 1440) {
      setFormError('Interval sinkronisasi Menara harus bilangan bulat antara 1 dan 1440 menit.')
      return
    }
    try {
      await updateSettings.mutateAsync({
        'externalSync.holidaySyncEnabled': holidayEnabled,
        'externalSync.holidaySyncTime': holidayTime,
        'externalSync.menaraAuthorityEnabled': menaraAuthorityEnabled,
        'externalSync.menaraSyncIntervalMinutes': intervalNum,
      })
      showToast({ title: 'Pengaturan sinkronisasi eksternal tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function onManualMenaraSync() {
    setFormError(null)
    try {
      const res = await syncMenara.mutateAsync()
      showToast({
        title: 'Sinkronisasi Menara selesai.',
        description: `${res.summary?.roster ?? 0} pegawai diproses.`,
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  async function onManualHolidaySync() {
    setFormError(null)
    try {
      const res = await syncHolidays.mutateAsync()
      showToast({
        title: 'Sinkronisasi hari libur selesai.',
        description: `${res.count} data hari libur diperbarui.`,
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <div className="space-y-6">
        <FormSection
          title="Status Koneksi Eksternal & Otoritas Menara"
          description="Indikator baca-saja dari konfigurasi server. Kredensial dan API key upstream tidak pernah ditampilkan di dashboard."
          action={
            <Button
              type="button"
              variant="outline"
              disabled={!data?.status.menaraSyncConfigured || syncMenara.isPending}
              onClick={() => void onManualMenaraSync()}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              {syncMenara.isPending ? 'Menyinkronkan...' : 'Sync Menara Now'}
            </Button>
          }
        >
          <div className="flex items-center justify-between rounded-md border border-border px-4 py-3">
            <div>
              <p className="text-sm font-medium text-foreground">Menara Sync</p>
              <p className="text-xs text-muted-foreground">
                Koneksi sumber data pegawai Menara (dikonfigurasi melalui environment server).
              </p>
            </div>
            <StatusBadge
              variant={data?.status.menaraSyncConfigured ? 'approved' : 'draft'}
            >
              {data?.status.menaraSyncConfigured
                ? 'Terkonfigurasi'
                : 'Belum dikonfigurasi'}
            </StatusBadge>
          </div>
        </FormSection>

        <form onSubmit={(e) => void onSubmit(e)}>
          <FormSection
            title="Sinkronisasi Menara & Hari Libur Nasional"
            description="Atur otoritas identitas Menara, interval sinkronisasi, serta jadwal sinkronisasi hari libur otomatis."
            action={
              <Button
                type="button"
                variant="outline"
                disabled={syncHolidays.isPending}
                onClick={() => void onManualHolidaySync()}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                {syncHolidays.isPending
                  ? 'Menyinkronkan...'
                  : 'Sinkronisasi Hari Libur Sekarang'}
              </Button>
            }
          >
            {formError ? (
              <p className="text-sm text-destructive" role="alert">
                {formError}
              </p>
            ) : null}

            <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
              <Checkbox
                id="menara-authority-enabled"
                checked={menaraAuthorityEnabled}
                onCheckedChange={(checked) =>
                  setMenaraAuthorityEnabled(checked === true)
                }
              />
              <Label
                htmlFor="menara-authority-enabled"
                className="cursor-pointer font-normal"
              >
                Aktifkan mode otoritas Menara (tolak pendaftaran mandiri nomor tak dikenal melalui WhatsApp)
              </Label>
            </div>

            <FormField
              id="menara-sync-interval"
              label="Interval sinkronisasi Menara (menit)"
              hint="Rentang 1–1440 menit, default 15 menit."
            >
              <Input
                id="menara-sync-interval"
                type="number"
                min={1}
                max={1440}
                value={menaraSyncInterval}
                onChange={(ev) => setMenaraSyncInterval(ev.target.value)}
                required
              />
            </FormField>

            <Separator />

            <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
              <Checkbox
                id="holiday-sync-enabled"
                checked={holidayEnabled}
                onCheckedChange={(checked) => setHolidayEnabled(checked === true)}
              />
              <Label
                htmlFor="holiday-sync-enabled"
                className="cursor-pointer font-normal"
              >
                Aktifkan sinkronisasi hari libur nasional otomatis setiap hari
              </Label>
            </div>

            <FormField
              id="holiday-sync-time"
              label="Jam sinkronisasi harian"
              hint="Format 24 jam (HH:MM), default 03:00."
            >
              <Input
                id="holiday-sync-time"
                type="time"
                value={holidayTime}
                onChange={(ev) => setHolidayTime(ev.target.value)}
                required
              />
            </FormField>

            <div className="flex justify-end">
              <Button type="submit" disabled={updateSettings.isPending}>
                {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Sinkronisasi'}
              </Button>
            </div>
          </FormSection>
        </form>
      </div>
    </DataStatePanel>
  )
}

function TrustGateTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const { toast: showToast } = useToast()
  const updateSettings = useUpdateOperationalSettings()

  const [vcardDisplayName, setVcardDisplayName] = useState('BPS Reminder Bot')
  const [vcardOrg, setVcardOrg] = useState('Badan Pusat Statistik')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setVcardDisplayName(
      data.settings['trustGate.vcardDisplayName'] ?? 'BPS Reminder Bot',
    )
    setVcardOrg(data.settings['trustGate.vcardOrg'] ?? 'Badan Pusat Statistik')
  }, [data])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    if (!vcardDisplayName.trim()) {
      setFormError('Nama tampilan vCard wajib diisi.')
      return
    }
    try {
      await updateSettings.mutateAsync({
        'trustGate.vcardDisplayName': vcardDisplayName.trim(),
        'trustGate.vcardOrg': vcardOrg.trim(),
      })
      showToast({ title: 'Pengaturan Trust Gate & vCard tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-6">
        <FormSection
          title="Trust Gate & Kartu Kontak Resmi (vCard)"
          description="Identitas vCard yang dikirim otomatis saat Cold contact mengirim pesan pertama atau menerima undangan aktivasi."
        >
          {formError ? (
            <p className="text-sm text-destructive" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="trust-vcard-display-name"
              label="Nama tampilan vCard"
              hint="Ditampilkan saat pegawai menyimpan kontak bot dalam satu ketukan."
            >
              <Input
                id="trust-vcard-display-name"
                value={vcardDisplayName}
                onChange={(ev) => setVcardDisplayName(ev.target.value)}
                required
                maxLength={80}
              />
            </FormField>

            <FormField
              id="trust-vcard-org"
              label="Organisasi vCard"
              hint="Opsional, ditampilkan pada kolom organisasi kartu kontak."
            >
              <Input
                id="trust-vcard-org"
                value={vcardOrg}
                onChange={(ev) => setVcardOrg(ev.target.value)}
                maxLength={80}
              />
            </FormField>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={updateSettings.isPending}>
              {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Trust Gate'}
            </Button>
          </div>
        </FormSection>
      </form>
    </DataStatePanel>
  )
}

function ApiKeysTab() {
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">
          Key aktif ({keys.length})
        </p>
        <div className="flex items-center gap-2">
          <RefreshButton
            onClick={() => void keysQuery.refetch()}
            busy={listBusy}
          />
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
        </div>
      </div>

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
        onCancel={() =>
          !revokeKey.isPending ? setRevokeTarget(null) : undefined
        }
      />
    </div>
  )
}

export function SettingsPage() {
  const settingsQuery = useOperationalSettings()
  const settingsError = settingsQuery.error?.message ?? null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pengaturan"
        description="Kelola konfigurasi operasional live, sinkronisasi eksternal, dan API keys tanpa restart proses"
      />

      {settingsError ? (
        <p className="text-sm text-destructive" role="alert">
          {settingsError}
        </p>
      ) : null}

      <Tabs defaultValue="bot-health" className="space-y-4">
        <TabsList className="flex h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="bot-health">Kesehatan Bot & Alert</TabsTrigger>
          <TabsTrigger value="external-sync">Sinkronisasi Eksternal</TabsTrigger>
          <TabsTrigger value="api-keys">API Keys</TabsTrigger>
          <TabsTrigger value="schedules">Jadwal & Mute</TabsTrigger>
          <TabsTrigger value="anti-ban">Anti-Ban & Wave</TabsTrigger>
          <TabsTrigger value="personal">Personal & Trust</TabsTrigger>
        </TabsList>

        <TabsContent value="bot-health">
          <BotHealthTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="external-sync">
          <ExternalSyncTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="api-keys">
          <ApiKeysTab />
        </TabsContent>

        <TabsContent value="schedules">
          <UpcomingTabPanel
            title="Jadwal & Kebijakan Mute"
            description="Pengaturan default jadwal reminder organisasi, SLA reminder, dan kebijakan #cuti mandiri."
          />
        </TabsContent>

        <TabsContent value="anti-ban">
          <UpcomingTabPanel
            title="Anti-Ban & Wave Pool"
            description="Pengaturan kapasitas Wave Pool 5 menit, jeda antar pesan global, dan TTL pembatasan ack 463."
          />
        </TabsContent>

        <TabsContent value="personal">
          <TrustGateTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
