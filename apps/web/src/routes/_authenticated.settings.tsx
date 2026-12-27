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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { StatusBadge } from '@/components/ui/status-badge'
import { TablePagination } from '@/components/ui/table-pagination'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { FormSheet } from '@/components/form-sheet'
import { useToast } from '@/hooks/use-toast'
import { Check, Copy, KeyRound, Pencil, Plus, RefreshCw } from 'lucide-react'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { RowActionDelete } from '../components/row-actions'
import { WhatsappBotsSection } from '../components/WhatsappBotsSection'
import { fadeIn, popIn } from '../lib/motion'
import {
  useApiKeys,
  useCreateApiKey,
  useOperationalSettings,
  useRevokeApiKey,
  useRotateApiKeyWebhookSecret,
  useSyncHolidaysNow,
  useSyncMenaraNow,
  useUpdateApiKey,
  useUpdateOperationalSettings,
  useWhatsappBots,
} from '../queries'
import type { OperationalSettingsResponse } from '../queries'

const PAGE_SIZE = 10

type KeyRow = {
  id: string
  name: string
  keyPrefix: string
  scopes: unknown
  appCode?: string | null
  appLabel?: string | null
  defaultCallbackUrl?: string | null
  hasWebhookSecret?: boolean
  webhookSecretUpdatedAt?: string | null
  botId?: string | null
  botName?: string | null
  createdAt: string
}

type ReportMode = 'off' | 'daily' | 'interval_hours'
type MuteApprovalPolicy = 'auto_approve' | 'admin_approval'
type DefaultAckMode = 'any_reply' | 'keyword' | 'none'
type DefaultFollowupStrategy = 'none' | 'periodic' | 'progressive'

export const Route = createFileRoute('/_authenticated/settings')({
  staticData: { label: 'Pengaturan' },
  beforeLoad: ({ context }) => {
    if (context.me.kind !== 'admin') throw redirect({ to: '/' })
  },
  component: SettingsPage,
})

function SchedulesMuteTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const { toast: showToast } = useToast()
  const updateSettings = useUpdateOperationalSettings()

  const [muteApprovalPolicy, setMuteApprovalPolicy] =
    useState<MuteApprovalPolicy>('auto_approve')
  const [maxSelfServiceMuteDays, setMaxSelfServiceMuteDays] = useState('14')
  const [reminderSlaMinutes, setReminderSlaMinutes] = useState('15')
  const [defaultAckMode, setDefaultAckMode] = useState<DefaultAckMode>('any_reply')
  const [defaultAckKeywords, setDefaultAckKeywords] = useState('sudah, siap, ok, selesai, 1')
  const [defaultFollowupStrategy, setDefaultFollowupStrategy] =
    useState<DefaultFollowupStrategy>('progressive')
  const [defaultFollowupIntervalMinutes, setDefaultFollowupIntervalMinutes] = useState('15')
  const [defaultFollowupIntervals, setDefaultFollowupIntervals] = useState('5, 8, 13, 21')
  const [defaultMaxFollowups, setDefaultMaxFollowups] = useState('3')
  const [defaultFollowupTemplate, setDefaultFollowupTemplate] = useState(
    '⏰ *[{count}/{max}]* Pengingat *{title}* — Halo *{name}*, mohon segera ditindaklanjuti. Balas pesan ini jika sudah selesai.',
  )
  const [defaultConfirmedTemplate, setDefaultConfirmedTemplate] = useState(
    '✅ *{title}* telah dikonfirmasi · Terima kasih, *{name}*!',
  )
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setMuteApprovalPolicy(data.settings['schedules.muteApprovalPolicy'])
    setMaxSelfServiceMuteDays(
      String(data.settings['schedules.maxSelfServiceMuteDays']),
    )
    setReminderSlaMinutes(
      String(data.settings['schedules.reminderSlaMinutes']),
    )
    setDefaultAckMode(data.settings['schedules.defaultAckMode'])
    setDefaultAckKeywords(data.settings['schedules.defaultAckKeywords'].join(', '))
    setDefaultFollowupStrategy(data.settings['schedules.defaultFollowupStrategy'])
    setDefaultFollowupIntervalMinutes(
      String(data.settings['schedules.defaultFollowupIntervalMinutes']),
    )
    setDefaultFollowupIntervals(data.settings['schedules.defaultFollowupIntervals'].join(', '))
    setDefaultMaxFollowups(String(data.settings['schedules.defaultMaxFollowups']))
    setDefaultFollowupTemplate(data.settings['schedules.defaultFollowupTemplate'])
    setDefaultConfirmedTemplate(data.settings['schedules.defaultConfirmedTemplate'])
  }, [data])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const maxDaysNum = Number(maxSelfServiceMuteDays)
    const slaNum = Number(reminderSlaMinutes)
    const periodicNum = Number(defaultFollowupIntervalMinutes)
    const maxFuNum = Number(defaultMaxFollowups)
    if (!Number.isInteger(maxDaysNum) || maxDaysNum < 1 || maxDaysNum > 90) {
      setFormError('Maksimal durasi mute mandiri harus bilangan bulat antara 1 dan 90 hari.')
      return
    }
    if (!Number.isInteger(slaNum) || slaNum < 1 || slaNum > 1440) {
      setFormError('SLA pengiriman reminder harus bilangan bulat antara 1 dan 1440 menit.')
      return
    }
    if (!Number.isInteger(periodicNum) || periodicNum < 1 || periodicNum > 1440) {
      setFormError('Interval follow-up periodik harus antara 1 dan 1440 menit.')
      return
    }
    if (!Number.isInteger(maxFuNum) || maxFuNum < 0 || maxFuNum > 20) {
      setFormError('Default maksimal follow-up harus bilangan bulat antara 0 dan 20.')
      return
    }
    const parsedIntervals = defaultFollowupIntervals
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 1440)
    if (parsedIntervals.length === 0) {
      setFormError('Interval progresif harus berisi minimal satu angka menit (1–1440), mis. 5, 8, 13, 21.')
      return
    }
    const parsedKeywords = defaultAckKeywords
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (defaultAckMode === 'keyword' && parsedKeywords.length === 0) {
      setFormError('Masukkan minimal satu kata kunci konfirmasi untuk mode keyword.')
      return
    }

    try {
      await updateSettings.mutateAsync({
        'schedules.muteApprovalPolicy': muteApprovalPolicy,
        'schedules.maxSelfServiceMuteDays': maxDaysNum,
        'schedules.reminderSlaMinutes': slaNum,
        'schedules.defaultAckMode': defaultAckMode,
        'schedules.defaultAckKeywords': parsedKeywords,
        'schedules.defaultFollowupStrategy': defaultFollowupStrategy,
        'schedules.defaultFollowupIntervalMinutes': periodicNum,
        'schedules.defaultFollowupIntervals': parsedIntervals,
        'schedules.defaultMaxFollowups': maxFuNum,
        'schedules.defaultFollowupTemplate': defaultFollowupTemplate.trim(),
        'schedules.defaultConfirmedTemplate': defaultConfirmedTemplate.trim(),
      })
      showToast({ title: 'Pengaturan jadwal & kebijakan mute tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-6">
        <FormSection
          title="Jadwal & Kebijakan Mute"
          description="Atur kebijakan mute mandiri (#cuti / #izin / #jeda), batas durasi mute pegawai, dan SLA pengiriman reminder."
        >
          {formError ? (
            <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="schedules-mute-approval"
              label="Kebijakan persetujuan #cuti mandiri"
              hint="Default auto_approve langsung mengaktifkan mute tanpa mengirim kode persetujuan ke WhatsApp admin."
            >
              <Select value={muteApprovalPolicy} onValueChange={(v) => setMuteApprovalPolicy(v as MuteApprovalPolicy)}>
                <SelectTrigger id="schedules-mute-approval">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto_approve">
                  Otomatis aktif (auto_approve)
                  </SelectItem>
                  <SelectItem value="admin_approval">
                  Persetujuan admin (admin_approval)
                  </SelectItem>
                </SelectContent>
              </Select>
            </FormField>

            <FormField
              id="schedules-max-mute-days"
              label="Maksimal durasi mute mandiri (hari)"
              hint="Batas hari maksimal yang dapat diajukan pegawai via #cuti (1–90 hari, default 14)."
            >
              <Input
                id="schedules-max-mute-days"
                type="number"
                min={1}
                max={90}
                value={maxSelfServiceMuteDays}
                onChange={(ev) => setMaxSelfServiceMuteDays(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="schedules-reminder-sla"
              label="SLA pengiriman reminder (menit)"
              hint="Batas waktu kedaluwarsa dihitung sejak jadwal rilis gelombang (1–1440 menit, default 15)."
            >
              <Input
                id="schedules-reminder-sla"
                type="number"
                min={1}
                max={1440}
                value={reminderSlaMinutes}
                onChange={(ev) => setReminderSlaMinutes(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <Separator className="my-4" />
          <div className="space-y-4">
            <h4 className="text-sm font-medium">Default Global Mesin Reminder</h4>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="schedules-default-ack-mode"
                label="Default mode konfirmasi"
                hint="Dipakai reminder yang tidak menimpa mode konfirmasinya sendiri."
              >
                <Select value={defaultAckMode} onValueChange={(v) => setDefaultAckMode(v as DefaultAckMode)}>
                  <SelectTrigger id="schedules-default-ack-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any_reply">Balasan apa saja (any_reply)</SelectItem>
                    <SelectItem value="keyword">Kata kunci tertentu (keyword)</SelectItem>
                    <SelectItem value="none">Satu arah tanpa konfirmasi (none)</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>

              <FormField
                id="schedules-default-ack-keywords"
                label="Default kata kunci konfirmasi"
                hint="Pisahkan dengan koma (tidak peka huruf besar/kecil)."
              >
                <Input
                  id="schedules-default-ack-keywords"
                  value={defaultAckKeywords}
                  onChange={(ev) => setDefaultAckKeywords(ev.target.value)}
                  placeholder="sudah, siap, ok, selesai"
                />
              </FormField>

              <FormField
                id="schedules-default-followup-strategy"
                label="Default strategi follow-up"
              >
                <Select value={defaultFollowupStrategy} onValueChange={(v) => setDefaultFollowupStrategy(v as DefaultFollowupStrategy)}>
                  <SelectTrigger id="schedules-default-followup-strategy">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Tanpa follow-up (none)</SelectItem>
                    <SelectItem value="periodic">Periodik interval tetap (periodic)</SelectItem>
                    <SelectItem value="progressive">Progresif / Fibonacci (progressive)</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>

              <FormField
                id="schedules-default-max-followups"
                label="Default maks follow-up"
              >
                <Input
                  id="schedules-default-max-followups"
                  type="number"
                  min={0}
                  max={20}
                  value={defaultMaxFollowups}
                  onChange={(ev) => setDefaultMaxFollowups(ev.target.value)}
                  required
                />
              </FormField>

              <FormField
                id="schedules-default-followup-interval"
                label="Interval periodik (menit)"
              >
                <Input
                  id="schedules-default-followup-interval"
                  type="number"
                  min={1}
                  max={1440}
                  value={defaultFollowupIntervalMinutes}
                  onChange={(ev) => setDefaultFollowupIntervalMinutes(ev.target.value)}
                  required
                />
              </FormField>

              <FormField
                id="schedules-default-followup-intervals"
                label="Daftar interval progresif (menit)"
                hint="Pisahkan dengan koma, contoh: 5, 8, 13, 21."
              >
                <Input
                  id="schedules-default-followup-intervals"
                  value={defaultFollowupIntervals}
                  onChange={(ev) => setDefaultFollowupIntervals(ev.target.value)}
                  placeholder="5, 8, 13, 21"
                />
              </FormField>
            </div>

            <FormField
              id="schedules-default-followup-template"
              label="Default template pesan follow-up"
              hint="Variabel: {count}, {max}, {title}, {name}."
            >
              <Textarea
                id="schedules-default-followup-template"
                rows={2}
                value={defaultFollowupTemplate}
                onChange={(ev) => setDefaultFollowupTemplate(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="schedules-default-confirmed-template"
              label="Default template pesan konfirmasi"
              hint="Variabel: {title}, {name}, {time}."
            >
              <Textarea
                id="schedules-default-confirmed-template"
                rows={2}
                value={defaultConfirmedTemplate}
                onChange={(ev) => setDefaultConfirmedTemplate(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={updateSettings.isPending}>
              {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Kebijakan Mute'}
            </Button>
          </div>
        </FormSection>
      </form>
    </DataStatePanel>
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
            <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="bot-health-mode"
              label="Mode laporan kesehatan"
              hint="Dikirim melalui antrean worker agar andal pada deployment split-role."
            >
              <Select value={reportMode} onValueChange={(v) => setReportMode(v as ReportMode)}>
                <SelectTrigger id="bot-health-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">Nonaktif (off)</SelectItem>
                  <SelectItem value="daily">Harian (daily)</SelectItem>
                  <SelectItem value="interval_hours">Berkala per N jam (interval_hours)</SelectItem>
                </SelectContent>
              </Select>
            </FormField>

            {reportMode === 'daily' ? (
              <FormField
                id="bot-health-time"
                label="Jam laporan harian"
                hint="Format 24 jam (HH:MM), default 06:00."
                className={fadeIn}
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
                className={fadeIn}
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
  const [holidayApiUrl, setHolidayApiUrl] = useState('')
  const [menaraAuthorityEnabled, setMenaraAuthorityEnabled] = useState(true)
  const [menaraSyncInterval, setMenaraSyncInterval] = useState('15')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setHolidayEnabled(data.settings['externalSync.holidaySyncEnabled'])
    setHolidayTime(data.settings['externalSync.holidaySyncTime'])
    setHolidayApiUrl(data.settings['externalSync.holidayApiUrl'])
    setMenaraAuthorityEnabled(data.settings['externalSync.menaraAuthorityEnabled'])
    setMenaraSyncInterval(
      String(data.settings['externalSync.menaraSyncIntervalMinutes']),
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
    const trimmedHolidayUrl = holidayApiUrl.trim()
    if (!trimmedHolidayUrl) {
      setFormError('URL API hari libur tidak boleh kosong.')
      return
    }
    try {
      await updateSettings.mutateAsync({
        'externalSync.holidaySyncEnabled': holidayEnabled,
        'externalSync.holidaySyncTime': holidayTime,
        'externalSync.holidayApiUrl': trimmedHolidayUrl,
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
              <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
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

            <FormField
              id="holiday-api-url"
              label="URL API Hari Libur"
              hint="Endpoint HTTP(S) publik sumber hari libur nasional (divalidasi SSRF; default dari HOLIDAY_API_URL)."
            >
              <Input
                id="holiday-api-url"
                type="url"
                placeholder="https://api-harilibur.vercel.app/api"
                value={holidayApiUrl}
                onChange={(ev) => setHolidayApiUrl(ev.target.value)}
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

  const [personalEnabled, setPersonalEnabled] = useState(true)
  const [maxActivePerUser, setMaxActivePerUser] = useState('5')
  const [personalMaxFollowups, setPersonalMaxFollowups] = useState('2')
  const [unansweredThreshold, setUnansweredThreshold] = useState('3')
  const [vcardDisplayName, setVcardDisplayName] = useState('BPS Reminder Bot')
  const [vcardOrg, setVcardOrg] = useState('Badan Pusat Statistik')
  const [coldContactFooter, setColdContactFooter] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setPersonalEnabled(data.settings['personalReminders.enabled'])
    setMaxActivePerUser(
      String(data.settings['personalReminders.maxActivePerUser']),
    )
    setPersonalMaxFollowups(
      String(data.settings['personalReminders.maxFollowups']),
    )
    setUnansweredThreshold(
      String(
        data.settings['personalReminders.unansweredAutoPauseThreshold'],
      ),
    )
    setVcardDisplayName(data.settings['trustGate.vcardDisplayName'])
    setVcardOrg(data.settings['trustGate.vcardOrg'])
    setColdContactFooter(data.settings['trustGate.coldContactFooter'])
  }, [data])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const maxActiveNum = Number(maxActivePerUser)
    const maxFuNum = Number(personalMaxFollowups)
    const thresholdNum = Number(unansweredThreshold)
    if (!Number.isInteger(maxActiveNum) || maxActiveNum < 1 || maxActiveNum > 50) {
      setFormError('Kuota pengingat pribadi aktif harus bilangan bulat antara 1 dan 50.')
      return
    }
    if (!Number.isInteger(maxFuNum) || maxFuNum < 0 || maxFuNum > 10) {
      setFormError('Maksimal follow-up pengingat pribadi harus bilangan bulat antara 0 dan 10.')
      return
    }
    if (!Number.isInteger(thresholdNum) || thresholdNum < 1 || thresholdNum > 20) {
      setFormError('Ambang batas jeda otomatis (unanswered) harus bilangan bulat antara 1 dan 20.')
      return
    }
    if (!vcardDisplayName.trim()) {
      setFormError('Nama tampilan vCard wajib diisi.')
      return
    }
    try {
      await updateSettings.mutateAsync({
        'personalReminders.enabled': personalEnabled,
        'personalReminders.maxActivePerUser': maxActiveNum,
        'personalReminders.maxFollowups': maxFuNum,
        'personalReminders.unansweredAutoPauseThreshold': thresholdNum,
        'trustGate.vcardDisplayName': vcardDisplayName.trim(),
        'trustGate.vcardOrg': vcardOrg.trim(),
        'trustGate.coldContactFooter': coldContactFooter.trim(),
      })
      showToast({ title: 'Pengaturan Pengingat Pribadi & Trust Gate tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-6">
        <FormSection
          title="Pengingat Pribadi & Trust Gate"
          description="Atur kuota, follow-up, dan jeda otomatis pengingat pribadi pegawai (#ingatkan) serta identitas vCard dan footer onboarding untuk Cold contact."
        >
          {formError ? (
            <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
              {formError}
            </p>
          ) : null}

          <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
            <Checkbox
              id="personal-reminders-enabled"
              checked={personalEnabled}
              onCheckedChange={(checked) => setPersonalEnabled(checked === true)}
            />
            <Label
              htmlFor="personal-reminders-enabled"
              className="cursor-pointer font-normal"
            >
              Aktifkan fitur Pengingat Pribadi (#ingatkan) untuk pegawai Verified contact
            </Label>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField
              id="personal-max-active"
              label="Kuota aktif per pegawai"
              hint="Maksimal pengingat pribadi aktif secara bersamaan (1–50, default 5)."
            >
              <Input
                id="personal-max-active"
                type="number"
                min={1}
                max={50}
                value={maxActivePerUser}
                onChange={(ev) => setMaxActivePerUser(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="personal-max-followups"
              label="Maks follow-up pribadi"
              hint="Batas pengingat susulan per pengingat pribadi (0–10, default 2)."
            >
              <Input
                id="personal-max-followups"
                type="number"
                min={0}
                max={10}
                value={personalMaxFollowups}
                onChange={(ev) => setPersonalMaxFollowups(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="personal-autopause-threshold"
              label="Ambang jeda otomatis"
              hint="Jumlah kejadian tak dibalas berturut-turut sebelum dijeda otomatis (1–20, default 3)."
            >
              <Input
                id="personal-autopause-threshold"
                type="number"
                min={1}
                max={20}
                value={unansweredThreshold}
                onChange={(ev) => setUnansweredThreshold(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <Separator className="my-2" />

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

          <FormField
            id="trust-cold-contact-footer"
            label="Footer onboarding Cold contact"
            hint="Otomatis ditambahkan pada notifikasi transaksional aplikasi ke pegawai yang belum terverifikasi. Kosongkan untuk menonaktifkan."
          >
            <Input
              id="trust-cold-contact-footer"
              value={coldContactFooter}
              onChange={(ev) => setColdContactFooter(ev.target.value)}
              maxLength={500}
            />
          </FormField>

          <div className="flex justify-end">
            <Button type="submit" disabled={updateSettings.isPending}>
              {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Pengingat Pribadi & Trust Gate'}
            </Button>
          </div>
        </FormSection>
      </form>
    </DataStatePanel>
  )
}

function ApiKeysTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [newAppCode, setNewAppCode] = useState('')
  const [newAppLabel, setNewAppLabel] = useState('')
  const [newCallbackUrl, setNewCallbackUrl] = useState('')
  const [newBotId, setNewBotId] = useState('')
  const [newGenSecret, setNewGenSecret] = useState(true)
  const [scopeRead, setScopeRead] = useState(true)
  const [scopeWrite, setScopeWrite] = useState(true)
  const [revealed, setRevealed] = useState<{
    key?: string
    webhookSecret?: string
    title: string
  } | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<KeyRow | null>(null)
  const [editName, setEditName] = useState('')
  const [editAppCode, setEditAppCode] = useState('')
  const [editAppLabel, setEditAppLabel] = useState('')
  const [editCallbackUrl, setEditCallbackUrl] = useState('')
  const [editBotId, setEditBotId] = useState('')
  const [editScopeRead, setEditScopeRead] = useState(true)
  const [editScopeWrite, setEditScopeWrite] = useState(true)
  const [rotateTarget, setRotateTarget] = useState<KeyRow | null>(null)
  const [copiedField, setCopiedField] = useState<'key' | 'secret' | null>(null)
  const [page, setPage] = useState(0)
  const [revokeTarget, setRevokeTarget] = useState<KeyRow | null>(null)

  // Gateway operational settings
  const [notifySlaMinutes, setNotifySlaMinutes] = useState('15')
  const [maxMessageLength, setMaxMessageLength] = useState('4096')
  const [webhookMaxAttempts, setWebhookMaxAttempts] = useState('5')
  const [gwError, setGwError] = useState<string | null>(null)

  const { toast: showToast } = useToast()
  const keysQuery = useApiKeys<{ keys?: KeyRow[] }>()
  const botsQuery = useWhatsappBots()
  const activeBots = (botsQuery.data?.bots ?? []).filter((b) => b.adminState === 'active')
  const createKey = useCreateApiKey()
  const updateKey = useUpdateApiKey(editTarget?.id ?? '')
  const rotateSecret = useRotateApiKeyWebhookSecret(rotateTarget?.id ?? '')
  const revokeKey = useRevokeApiKey(revokeTarget?.id ?? '')
  const updateSettings = useUpdateOperationalSettings()

  const keys = keysQuery.data?.keys ?? []
  const listBusy = keysQuery.isFetching
  const loadError = error ?? keysQuery.error?.message ?? null
  const sheetError = sheetOpen || Boolean(editTarget) ? error : null

  useEffect(() => {
    if (!data) return
    setNotifySlaMinutes(String(data.settings['gateway.notificationSlaMinutes']))
    setMaxMessageLength(String(data.settings['gateway.maxMessageLength']))
    setWebhookMaxAttempts(String(data.settings['gateway.webhookMaxAttempts']))
  }, [data])

  function handleSheetOpenChange(open: boolean) {
    setSheetOpen(open)
    if (!open) setError(null)
  }

  function openEditSheet(k: KeyRow) {
    const scopes = Array.isArray(k.scopes) ? k.scopes.map(String) : []
    setEditTarget(k)
    setEditName(k.name)
    setEditAppCode(k.appCode ?? '')
    setEditAppLabel(k.appLabel ?? '')
    setEditCallbackUrl(k.defaultCallbackUrl ?? '')
    setEditBotId(k.botId ?? '')
    setEditScopeRead(scopes.includes('read'))
    setEditScopeWrite(scopes.includes('write'))
    setError(null)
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
        key: 'app',
        header: 'Aplikasi',
        cell: (k) =>
          k.appCode ? (
            <span className="font-mono text-xs">
              {k.appCode}
              {k.appLabel ? ` (${k.appLabel})` : ''}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">Legacy</span>
          ),
      },
      {
        key: 'sender',
        header: 'Pengirim',
        cell: (k) => k.botName ?? k.botId ?? '—',
        className: 'text-xs text-muted-foreground',
      },
      {
        key: 'callback',
        header: 'Default Callback',
        cell: (k) =>
          k.defaultCallbackUrl ? (
            <span className="block max-w-[200px] truncate font-mono text-xs" title={k.defaultCallbackUrl}>
              {k.defaultCallbackUrl}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        key: 'webhookSecret',
        header: 'Webhook Secret',
        cell: (k) => (
          <StatusBadge variant={k.hasWebhookSecret ? 'approved' : 'draft'}>
            {k.hasWebhookSecret ? 'Khusus Aplikasi' : 'Fallback Global'}
          </StatusBadge>
        ),
      },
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
    setCopiedField(null)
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
      const res = await createKey.mutateAsync({
        name: newName.trim(),
        scopes,
        appCode: newAppCode.trim() || null,
        appLabel: newAppLabel.trim() || null,
        defaultCallbackUrl: newCallbackUrl.trim() || null,
        ...(newBotId ? { botId: newBotId } : {}),
        generateWebhookSecret: newGenSecret,
      })
      setRevealed({
        key: res.key,
        webhookSecret: res.webhookSecret,
        title: 'Simpan sekarang — hanya ditampilkan sekali',
      })
      setNewName('')
      setNewAppCode('')
      setNewAppLabel('')
      setNewCallbackUrl('')
      setNewBotId('')
      setSheetOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function onEdit(e: FormEvent) {
    e.preventDefault()
    if (!editTarget) return
    const scopes: string[] = []
    if (editScopeRead) scopes.push('read')
    if (editScopeWrite) scopes.push('write')
    if (!scopes.length) {
      setError('Pilih minimal satu scope.')
      return
    }
    setError(null)
    try {
      await updateKey.mutateAsync({
        name: editName.trim(),
        scopes,
        appCode: editAppCode.trim() || null,
        appLabel: editAppLabel.trim() || null,
        defaultCallbackUrl: editCallbackUrl.trim() || null,
        ...(editBotId && editBotId !== (editTarget.botId ?? '') ? { botId: editBotId } : {}),
      })
      setEditTarget(null)
      showToast({ title: 'Profil aplikasi API key diperbarui.' })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmRotateSecret() {
    if (!rotateTarget) return
    setError(null)
    try {
      const res = await rotateSecret.mutateAsync()
      setRevealed({
        webhookSecret: res.webhookSecret,
        title: `Webhook secret baru untuk ${rotateTarget.name} — hanya ditampilkan sekali`,
      })
      setRotateTarget(null)
      showToast({ title: 'Webhook secret berhasil dirotasi.' })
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

  async function copySecretValue(value: string, field: 'key' | 'secret') {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
      showToast({
        title: field === 'key' ? 'API key disalin.' : 'Webhook secret disalin.',
      })
    } catch {
      showToast({
        title: 'Gagal menyalin.',
        description: 'Salin manual dari blok teks di bawah.',
      })
    }
  }

  async function onSaveGatewaySettings(e: FormEvent) {
    e.preventDefault()
    setGwError(null)
    const slaNum = Number(notifySlaMinutes)
    const maxLenNum = Number(maxMessageLength)
    const maxAttemptsNum = Number(webhookMaxAttempts)
    if (!Number.isInteger(slaNum) || slaNum < 1 || slaNum > 1440) {
      setGwError('SLA notifikasi harus bilangan bulat antara 1 dan 1440 menit.')
      return
    }
    if (!Number.isInteger(maxLenNum) || maxLenNum < 100 || maxLenNum > 4096) {
      setGwError('Panjang pesan maksimum harus antara 100 dan 4096 karakter.')
      return
    }
    if (!Number.isInteger(maxAttemptsNum) || maxAttemptsNum < 1 || maxAttemptsNum > 20) {
      setGwError('Maksimal percobaan ulang webhook harus antara 1 dan 20.')
      return
    }
    try {
      await updateSettings.mutateAsync({
        'gateway.notificationSlaMinutes': slaNum,
        'gateway.maxMessageLength': maxLenNum,
        'gateway.webhookMaxAttempts': maxAttemptsNum,
      })
      showToast({ title: 'Pengaturan gateway notifikasi tersimpan.' })
    } catch (err) {
      setGwError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-medium text-muted-foreground">
            Profil aplikasi & API key aktif ({keys.length})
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
              title="Buat profil aplikasi & API key baru"
              description="Nilai penuh API key dan webhook secret hanya ditampilkan sekali setelah dibuat."
              error={sheetError}
              busy={createKey.isPending}
              submitLabel="Buat"
              onSubmit={(e) => void onCreate(e)}
            >
              <FormField id="api-key-name" label="Nama">
                <Input
                  id="api-key-name"
                  placeholder="Menara Produksi"
                  value={newName}
                  onChange={(ev) => setNewName(ev.target.value)}
                  required
                />
              </FormField>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="api-key-app-code"
                  label="Kode aplikasi (opsional)"
                  hint="Contoh: menara, kinara, suaraku"
                >
                  <Input
                    id="api-key-app-code"
                    placeholder="menara"
                    value={newAppCode}
                    onChange={(ev) => setNewAppCode(ev.target.value)}
                  />
                </FormField>
                <FormField
                  id="api-key-app-label"
                  label="Label header (opsional)"
                  hint="Default: huruf kapital kode aplikasi"
                >
                  <Input
                    id="api-key-app-label"
                    placeholder="MENARA"
                    value={newAppLabel}
                    onChange={(ev) => setNewAppLabel(ev.target.value)}
                  />
                </FormField>
              </div>
              <FormField
                id="api-key-callback-url"
                label="Default Callback URL (opsional)"
                hint="URL webhook HTTPS tujuan status SENT/FAILED/EXPIRED."
              >
                <Input
                  id="api-key-callback-url"
                  type="url"
                  placeholder="https://menara.example.com/webhooks/new-reminder"
                  value={newCallbackUrl}
                  onChange={(ev) => setNewCallbackUrl(ev.target.value)}
                />
              </FormField>
              {activeBots.length > 0 ? (
                <FormField id="api-key-bot" label="Pengirim WhatsApp">
                  <Select
                    value={newBotId || activeBots.find((b) => b.isPrimary)?.id || activeBots[0]?.id || ''}
                    onValueChange={setNewBotId}
                  >
                    <SelectTrigger id="api-key-bot" aria-label="Pilih pengirim WhatsApp API key">
                      <SelectValue placeholder="Pilih bot pengirim" />
                    </SelectTrigger>
                    <SelectContent>
                      {activeBots.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                          {bot.phone ? ` (${bot.phone})` : ''}
                          {bot.isPrimary ? ' · Utama' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              ) : null}
              <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                <Checkbox
                  id="api-key-gen-webhook-secret"
                  checked={newGenSecret}
                  onCheckedChange={(checked) =>
                    setNewGenSecret(checked === true)
                  }
                />
                <Label
                  htmlFor="api-key-gen-webhook-secret"
                  className="cursor-pointer font-normal"
                >
                  Buat webhook secret khusus aplikasi (terisolasi per key)
                </Label>
              </div>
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

        {loadError && !sheetOpen && !editTarget ? (
          <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
            {loadError}
          </p>
        ) : null}

        {revealed ? (
          <Alert variant="warning" className={fadeIn}>
            <AlertTitle>{revealed.title}</AlertTitle>
            <AlertDescription className="space-y-4">
              <p className="text-sm leading-6">
                Simpan kredensial ini di environment aplikasi klien Anda. Setelah
                pesan ini ditutup, nilai penuh tidak akan ditampilkan lagi.
              </p>
              {revealed.key ? (
                <div className="space-y-2 rounded-lg border border-border bg-background p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    API Key Baru
                  </p>
                  <code className="block break-all font-mono text-sm leading-6 text-foreground">
                    {revealed.key}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copySecretValue(revealed.key!, 'key')}
                  >
                    {copiedField === 'key' ? (
                      <Check className={`mr-2 h-4 w-4 ${popIn}`} />
                    ) : (
                      <Copy className="mr-2 h-4 w-4" />
                    )}
                    {copiedField === 'key' ? 'Tersalin' : 'Salin API key'}
                  </Button>
                </div>
              ) : null}
              {revealed.webhookSecret ? (
                <div className="space-y-2 rounded-lg border border-border bg-background p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    Webhook Secret (HMAC-SHA256)
                  </p>
                  <code className="block break-all font-mono text-sm leading-6 text-foreground">
                    {revealed.webhookSecret}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void copySecretValue(revealed.webhookSecret!, 'secret')
                    }
                  >
                    {copiedField === 'secret' ? (
                      <Check className={`mr-2 h-4 w-4 ${popIn}`} />
                    ) : (
                      <Copy className="mr-2 h-4 w-4" />
                    )}
                    {copiedField === 'secret'
                      ? 'Tersalin'
                      : 'Salin webhook secret'}
                  </Button>
                </div>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRevealed(null)}
              >
                Tutup
              </Button>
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
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={listBusy}
                      onClick={() => openEditSheet(k)}
                      aria-label={`Ubah profil ${k.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={listBusy}
                      onClick={() => setRotateTarget(k)}
                      aria-label={`Rotasi webhook secret ${k.name}`}
                    >
                      <KeyRound className="h-4 w-4" />
                    </Button>
                    <RowActionDelete
                      onClick={() => setRevokeTarget(k)}
                      disabled={listBusy}
                      label="Cabut"
                    />
                  </div>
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

        <FormSheet
          open={Boolean(editTarget)}
          onOpenChange={(open) => {
            if (!open) {
              setEditTarget(null)
              setError(null)
            }
          }}
          title="Ubah profil aplikasi"
          description="Perbarui kode aplikasi, label header, default callback URL, atau scope API key."
          error={sheetError}
          busy={updateKey.isPending}
          submitLabel="Simpan Profil"
          onSubmit={(e) => void onEdit(e)}
        >
          <FormField id="edit-api-key-name" label="Nama">
            <Input
              id="edit-api-key-name"
              value={editName}
              onChange={(ev) => setEditName(ev.target.value)}
              required
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="edit-api-key-app-code" label="Kode aplikasi">
              <Input
                id="edit-api-key-app-code"
                value={editAppCode}
                onChange={(ev) => setEditAppCode(ev.target.value)}
              />
            </FormField>
            <FormField id="edit-api-key-app-label" label="Label header">
              <Input
                id="edit-api-key-app-label"
                value={editAppLabel}
                onChange={(ev) => setEditAppLabel(ev.target.value)}
              />
            </FormField>
          </div>
          <FormField id="edit-api-key-callback-url" label="Default Callback URL">
            <Input
              id="edit-api-key-callback-url"
              type="url"
              value={editCallbackUrl}
              onChange={(ev) => setEditCallbackUrl(ev.target.value)}
            />
          </FormField>
          {activeBots.length > 0 ? (
            <FormField id="edit-api-key-bot" label="Pengirim WhatsApp">
              <Select value={editBotId} onValueChange={setEditBotId}>
                <SelectTrigger id="edit-api-key-bot" aria-label="Ubah pengirim WhatsApp API key">
                  <SelectValue placeholder={editTarget?.botName ?? editTarget?.botId ?? 'Pilih bot pengirim'} />
                </SelectTrigger>
                <SelectContent>
                  {activeBots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                      {bot.phone ? ` (${bot.phone})` : ''}
                      {bot.isPrimary ? ' · Utama' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          ) : null}
          <FormField label="Scopes">
            <div className="space-y-2">
              <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                <Checkbox
                  id="edit-api-key-scope-read"
                  checked={editScopeRead}
                  onCheckedChange={(checked) =>
                    setEditScopeRead(checked === true)
                  }
                />
                <Label htmlFor="edit-api-key-scope-read" className="cursor-pointer font-normal">
                  read
                </Label>
              </div>
              <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                <Checkbox
                  id="edit-api-key-scope-write"
                  checked={editScopeWrite}
                  onCheckedChange={(checked) =>
                    setEditScopeWrite(checked === true)
                  }
                />
                <Label htmlFor="edit-api-key-scope-write" className="cursor-pointer font-normal">
                  write
                </Label>
              </div>
            </div>
          </FormField>
        </FormSheet>

        <ConfirmDialog
          open={Boolean(rotateTarget)}
          title="Rotasi webhook secret?"
          description={
            rotateTarget ? (
              <>
                Webhook secret baru akan dibuat untuk{' '}
                <strong>{rotateTarget.name}</strong>. Secret lama segera tidak
                berlaku untuk penandatanganan webhook berikutnya.
              </>
            ) : null
          }
          confirmLabel="Rotasi Secret"
          busy={rotateSecret.isPending}
          showReason={false}
          onConfirm={confirmRotateSecret}
          onCancel={() =>
            !rotateSecret.isPending ? setRotateTarget(null) : undefined
          }
        />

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

      <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
        <form onSubmit={(e) => void onSaveGatewaySettings(e)}>
          <FormSection
            title="Kebijakan Gateway Notifikasi"
            description="Atur SLA pengiriman notifikasi aplikasi, panjang pesan maksimum, dan batas percobaan ulang webhook secara langsung."
          >
            {gwError ? (
              <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
                {gwError}
              </p>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-3">
              <FormField
                id="gateway-notify-sla"
                label="SLA notifikasi (menit)"
                hint="Dihitung relatif terhadap jadwal rilis wave (default 15 menit)."
              >
                <Input
                  id="gateway-notify-sla"
                  type="number"
                  min={1}
                  max={1440}
                  value={notifySlaMinutes}
                  onChange={(ev) => setNotifySlaMinutes(ev.target.value)}
                  required
                />
              </FormField>

              <FormField
                id="gateway-max-message-length"
                label="Panjang pesan maksimum"
                hint="Rentang 100–4096 karakter (default 4096)."
              >
                <Input
                  id="gateway-max-message-length"
                  type="number"
                  min={100}
                  max={4096}
                  value={maxMessageLength}
                  onChange={(ev) => setMaxMessageLength(ev.target.value)}
                  required
                />
              </FormField>

              <FormField
                id="gateway-webhook-max-attempts"
                label="Maks. percobaan ulang webhook"
                hint="Exponential backoff, rentang 1–20 (default 5)."
              >
                <Input
                  id="gateway-webhook-max-attempts"
                  type="number"
                  min={1}
                  max={20}
                  value={webhookMaxAttempts}
                  onChange={(ev) => setWebhookMaxAttempts(ev.target.value)}
                  required
                />
              </FormField>
            </div>

            <div className="flex justify-end">
              <Button type="submit" disabled={updateSettings.isPending}>
                {updateSettings.isPending
                  ? 'Menyimpan...'
                  : 'Simpan Kebijakan Gateway'}
              </Button>
            </div>
          </FormSection>
        </form>
      </DataStatePanel>
    </div>
  )
}

function AntiBanWaveTab({
  data,
  loading,
}: {
  data: OperationalSettingsResponse | undefined
  loading: boolean
}) {
  const { toast: showToast } = useToast()
  const updateSettings = useUpdateOperationalSettings()

  const [waveCapacity, setWaveCapacity] = useState('20')
  const [globalMinDelayMs, setGlobalMinDelayMs] = useState('4000')
  const [globalMaxDelayMs, setGlobalMaxDelayMs] = useState('8000')
  const [perPhoneMinMs, setPerPhoneMinMs] = useState('3000')
  const [perPhoneJitterMs, setPerPhoneJitterMs] = useState('2000')
  const [perPhoneTrustedMinMs, setPerPhoneTrustedMinMs] = useState('1000')
  const [perPhoneTrustedJitterMs, setPerPhoneTrustedJitterMs] = useState('500')
  const [blastMaxRecipients, setBlastMaxRecipients] = useState('100')
  const [blastSkipColdContacts, setBlastSkipColdContacts] = useState(true)
  const [reachoutBlockTtlHours, setReachoutBlockTtlHours] = useState('24')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setWaveCapacity(String(data.settings['antiBan.waveCapacity']))
    setGlobalMinDelayMs(String(data.settings['antiBan.globalMinDelayMs']))
    setGlobalMaxDelayMs(String(data.settings['antiBan.globalMaxDelayMs']))
    setPerPhoneMinMs(String(data.settings['antiBan.perPhoneMinMs']))
    setPerPhoneJitterMs(String(data.settings['antiBan.perPhoneJitterMs']))
    setPerPhoneTrustedMinMs(String(data.settings['antiBan.perPhoneTrustedMinMs']))
    setPerPhoneTrustedJitterMs(
      String(data.settings['antiBan.perPhoneTrustedJitterMs']),
    )
    setBlastMaxRecipients(String(data.settings['antiBan.blastMaxRecipients']))
    setBlastSkipColdContacts(data.settings['antiBan.blastSkipColdContacts'])
    setReachoutBlockTtlHours(
      String(data.settings['antiBan.reachoutBlockTtlHours']),
    )
  }, [data])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)

    const waveCapNum = Number(waveCapacity)
    const gMin = Number(globalMinDelayMs)
    const gMax = Number(globalMaxDelayMs)
    const pMin = Number(perPhoneMinMs)
    const pJitter = Number(perPhoneJitterMs)
    const ptMin = Number(perPhoneTrustedMinMs)
    const ptJitter = Number(perPhoneTrustedJitterMs)
    const blastCap = Number(blastMaxRecipients)
    const ttlHours = Number(reachoutBlockTtlHours)

    if (!Number.isInteger(waveCapNum) || waveCapNum < 1 || waveCapNum > 200) {
      setFormError('Kapasitas Wave Pool harus bilangan bulat antara 1 dan 200.')
      return
    }
    if (!Number.isInteger(gMin) || gMin < 0 || gMin > 60_000) {
      setFormError('Jeda global minimum harus antara 0 dan 60000 ms.')
      return
    }
    if (!Number.isInteger(gMax) || gMax < 0 || gMax > 120_000) {
      setFormError('Jeda global maksimum harus antara 0 dan 120000 ms.')
      return
    }
    if (gMax < gMin) {
      setFormError(
        'Jeda global maksimum harus lebih besar atau sama dengan jeda global minimum.',
      )
      return
    }
    if (!Number.isInteger(pMin) || pMin < 0 || pMin > 60_000) {
      setFormError('Jeda minimum per nomor harus antara 0 dan 60000 ms.')
      return
    }
    if (!Number.isInteger(pJitter) || pJitter < 0 || pJitter > 60_000) {
      setFormError('Jitter per nomor harus antara 0 dan 60000 ms.')
      return
    }
    if (!Number.isInteger(ptMin) || ptMin < 0 || ptMin > 60_000) {
      setFormError('Jeda minimum per nomor terpercaya harus antara 0 dan 60000 ms.')
      return
    }
    if (!Number.isInteger(ptJitter) || ptJitter < 0 || ptJitter > 60_000) {
      setFormError('Jitter per nomor terpercaya harus antara 0 dan 60000 ms.')
      return
    }
    if (!Number.isInteger(blastCap) || blastCap < 1 || blastCap > 1000) {
      setFormError('Batas penerima #broadcast harus antara 1 dan 1000.')
      return
    }
    if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 720) {
      setFormError('TTL blokir ack 463 harus antara 1 dan 720 jam.')
      return
    }

    try {
      await updateSettings.mutateAsync({
        'antiBan.waveCapacity': waveCapNum,
        'antiBan.globalMinDelayMs': gMin,
        'antiBan.globalMaxDelayMs': gMax,
        'antiBan.perPhoneMinMs': pMin,
        'antiBan.perPhoneJitterMs': pJitter,
        'antiBan.perPhoneTrustedMinMs': ptMin,
        'antiBan.perPhoneTrustedJitterMs': ptJitter,
        'antiBan.blastMaxRecipients': blastCap,
        'antiBan.blastSkipColdContacts': blastSkipColdContacts,
        'antiBan.reachoutBlockTtlHours': ttlHours,
      })
      showToast({ title: 'Pengaturan Anti-Ban & Wave Pool tersimpan.' })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <DataStatePanel state={loading && !data ? 'loading' : 'ready'} title="">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-6">
        <FormSection
          title="Anti-Ban & Wave Pool"
          description="Atur kapasitas gelombang 5 menit, jeda antar pesan global, jeda per nomor (standar & kontak terpercaya), kebijakan #broadcast, dan TTL pembatasan ack 463."
        >
          {formError ? (
            <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
              {formError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="antiban-wave-capacity"
              label="Kapasitas Wave Pool (penerima / 5 menit)"
              hint="Jumlah penerima maksimal per jendela gelombang 5 menit (default 20)."
            >
              <Input
                id="antiban-wave-capacity"
                type="number"
                min={1}
                max={200}
                value={waveCapacity}
                onChange={(ev) => setWaveCapacity(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-reachout-ttl"
              label="TTL blokir ack 463 (jam)"
              hint="Lama penahanan outreach otomatis setelah error WhatsApp 463 (default 24 jam)."
            >
              <Input
                id="antiban-reachout-ttl"
                type="number"
                min={1}
                max={720}
                value={reachoutBlockTtlHours}
                onChange={(ev) => setReachoutBlockTtlHours(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-global-min"
              label="Jeda global minimum (ms)"
              hint="Batas bawah jeda acak antar pesan pada jalur normal/wave (default 4000 ms)."
            >
              <Input
                id="antiban-global-min"
                type="number"
                min={0}
                max={60000}
                value={globalMinDelayMs}
                onChange={(ev) => setGlobalMinDelayMs(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-global-max"
              label="Jeda global maksimum (ms)"
              hint="Batas atas jeda acak antar pesan pada jalur normal/wave (default 8000 ms)."
            >
              <Input
                id="antiban-global-max"
                type="number"
                min={0}
                max={120000}
                value={globalMaxDelayMs}
                onChange={(ev) => setGlobalMaxDelayMs(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="antiban-phone-min"
              label="Jeda minimum per nomor (standar, ms)"
              hint="Jeda minimal kirim berulang ke nomor yang sama (default 3000 ms)."
            >
              <Input
                id="antiban-phone-min"
                type="number"
                min={0}
                max={60000}
                value={perPhoneMinMs}
                onChange={(ev) => setPerPhoneMinMs(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-phone-jitter"
              label="Jitter per nomor (standar, ms)"
              hint="Tambahan acak untuk jeda standar per nomor (default 2000 ms)."
            >
              <Input
                id="antiban-phone-jitter"
                type="number"
                min={0}
                max={60000}
                value={perPhoneJitterMs}
                onChange={(ev) => setPerPhoneJitterMs(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-phone-trusted-min"
              label="Jeda minimum per nomor (terpercaya / Verified, ms)"
              hint="Profil lebih cepat untuk kontak terverifikasi (default 1000 ms)."
            >
              <Input
                id="antiban-phone-trusted-min"
                type="number"
                min={0}
                max={60000}
                value={perPhoneTrustedMinMs}
                onChange={(ev) => setPerPhoneTrustedMinMs(ev.target.value)}
                required
              />
            </FormField>

            <FormField
              id="antiban-phone-trusted-jitter"
              label="Jitter per nomor (terpercaya / Verified, ms)"
              hint="Tambahan acak untuk profil kontak terverifikasi (default 500 ms)."
            >
              <Input
                id="antiban-phone-trusted-jitter"
                type="number"
                min={0}
                max={60000}
                value={perPhoneTrustedJitterMs}
                onChange={(ev) => setPerPhoneTrustedJitterMs(ev.target.value)}
                required
              />
            </FormField>
          </div>

          <Separator />

          <div className="space-y-4">
            <FormField
              id="antiban-blast-cap"
              label="Batas penerima #broadcast"
              hint="Jumlah penerima maksimal per perintah #broadcast (dikirim 1:1 melalui Wave Pool)."
            >
              <Input
                id="antiban-blast-cap"
                type="number"
                min={1}
                max={1000}
                value={blastMaxRecipients}
                onChange={(ev) => setBlastMaxRecipients(ev.target.value)}
                required
              />
            </FormField>

            <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
              <Checkbox
                id="antiban-blast-skip-cold"
                checked={blastSkipColdContacts}
                onCheckedChange={(checked) =>
                  setBlastSkipColdContacts(checked === true)
                }
              />
              <Label
                htmlFor="antiban-blast-skip-cold"
                className="cursor-pointer font-normal"
              >
                Lewati kontak dingin (Cold contacts) saat menjalankan #broadcast
              </Label>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={updateSettings.isPending}>
              {updateSettings.isPending ? 'Menyimpan...' : 'Simpan Anti-Ban'}
            </Button>
          </div>
        </FormSection>
      </form>
    </DataStatePanel>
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
        <p className={`text-sm text-destructive ${fadeIn}`} role="alert">
          {settingsError}
        </p>
      ) : null}

      <Tabs defaultValue="bot-health" className="space-y-4">
        <TabsList className="flex h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="bot-health">Kesehatan Bot & Alert</TabsTrigger>
          <TabsTrigger value="whatsapp-bots">Akun WhatsApp</TabsTrigger>
          <TabsTrigger value="external-sync">Sinkronisasi Eksternal</TabsTrigger>
          <TabsTrigger value="api-keys">Profil Aplikasi & API Keys</TabsTrigger>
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

        <TabsContent value="whatsapp-bots">
          <WhatsappBotsSection />
        </TabsContent>

        <TabsContent value="external-sync">
          <ExternalSyncTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="api-keys">
          <ApiKeysTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="schedules">
          <SchedulesMuteTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="anti-ban">
          <AntiBanWaveTab
            data={settingsQuery.data}
            loading={settingsQuery.isLoading}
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
