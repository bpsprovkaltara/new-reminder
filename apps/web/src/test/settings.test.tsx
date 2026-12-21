import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderWithRouter } from './router-test-utils'

const toastSpy = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: toastSpy, dismiss: vi.fn() }),
  toast: (...args: unknown[]) => toastSpy(...args),
}))

// Radix Dialog/Sheet portal unmount hits a React 19 + jsdom hang; render inline
// while preserving the real form, inputs, submit handler, and confirm callbacks.
vi.mock('@/components/form-sheet', () => ({
  FormSheet: ({
    open,
    onOpenChange,
    trigger,
    title,
    error,
    submitLabel,
    onSubmit,
    children,
  }: {
    open: boolean
    onOpenChange: (next: boolean) => void
    trigger?: ReactNode
    title: string
    error?: string | null
    submitLabel: string
    onSubmit: (e: React.FormEvent<HTMLFormElement>) => void
    children: ReactNode
  }) => (
    <div>
      {trigger ? (
        <div onClick={() => onOpenChange(true)}>{trigger}</div>
      ) : null}
      {open ? (
        <div role="dialog" aria-label={title}>
          <form onSubmit={onSubmit}>
            {error ? <p role="alert">{error}</p> : null}
            {children}
            <button type="submit">{submitLabel}</button>
          </form>
        </div>
      ) : null}
    </div>
  ),
}))

// Radix Select content is portalled and unreliable in jsdom; render a native <select>
// carrying the trigger's id so labels, values and onValueChange stay under test.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string
    onValueChange?: (v: string) => void
    children: ReactNode
  }) => {
    const trigger = Children.toArray(children).find(
      (c): c is ReactElement<{ id?: string }> => isValidElement(c) && 'id' in (c.props as object),
    )
    return (
      <select id={trigger?.props.id} value={value} onChange={(e) => onValueChange?.(e.target.value)}>
        {children}
      </select>
    )
  },
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))

vi.mock('@/components/ui/confirm-action-dialog', () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel = 'Konfirmasi',
    onConfirm,
    onCancel,
  }: {
    open?: boolean
    title: string
    confirmLabel?: string
    onConfirm: (reason: string) => void | Promise<void>
    onCancel?: () => void
  }) =>
    open ? (
      <div role="alertdialog" aria-label={title}>
        <button type="button" onClick={() => void onConfirm('')}>
          {confirmLabel}
        </button>
        <button type="button" onClick={() => onCancel?.()}>
          Batal
        </button>
      </div>
    ) : null,
}))

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ADMIN_ME = { kind: 'admin', email: 'admin@example.com' }
const STATUS = {
  whatsapp: 'connected',
  reconnectAttempts: 0,
  adminPhone: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}
const WA_QR = {
  connected: true,
  qr: null,
  dataUrl: null,
  generatedAt: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}

const INITIAL_SETTINGS = {
  settings: {
    'botHealth.reportMode': 'daily',
    'botHealth.reportTime': '06:00',
    'botHealth.reportIntervalHours': 6,
    'botHealth.minOutageMinutes': 30,
    'botHealth.failureAlertCooldownMinutes': 10,
    'externalSync.holidaySyncEnabled': false,
    'externalSync.holidaySyncTime': '03:00',
    'externalSync.holidayApiUrl': 'https://libur.deno.dev/api',
    'externalSync.menaraAuthorityEnabled': true,
    'externalSync.menaraSyncIntervalMinutes': 15,
    'personalReminders.enabled': true,
    'personalReminders.maxActivePerUser': 5,
    'personalReminders.maxFollowups': 2,
    'personalReminders.unansweredAutoPauseThreshold': 3,
    'trustGate.vcardDisplayName': 'BPS Reminder Bot',
    'trustGate.vcardOrg': 'Badan Pusat Statistik',
    'trustGate.coldContactFooter':
      'Simpan nomor ini dan balas pesan ini sekali agar pengingat & layanan WhatsApp aktif penuh.',
    'gateway.notificationSlaMinutes': 15,
    'gateway.maxMessageLength': 4096,
    'gateway.webhookMaxAttempts': 5,
    'antiBan.waveCapacity': 20,
    'antiBan.globalMinDelayMs': 4000,
    'antiBan.globalMaxDelayMs': 8000,
    'antiBan.perPhoneMinMs': 3000,
    'antiBan.perPhoneJitterMs': 2000,
    'antiBan.perPhoneTrustedMinMs': 1000,
    'antiBan.perPhoneTrustedJitterMs': 500,
    'antiBan.blastMaxRecipients': 100,
    'antiBan.blastSkipColdContacts': true,
    'antiBan.reachoutBlockTtlHours': 24,
    'schedules.muteApprovalPolicy': 'auto_approve',
    'schedules.maxSelfServiceMuteDays': 14,
    'schedules.reminderSlaMinutes': 15,
    'schedules.defaultAckMode': 'any_reply',
    'schedules.defaultAckKeywords': ['sudah', 'siap', 'ok', 'selesai', '1'],
    'schedules.defaultFollowupStrategy': 'progressive',
    'schedules.defaultFollowupIntervalMinutes': 15,
    'schedules.defaultFollowupIntervals': [5, 8, 13, 21],
    'schedules.defaultMaxFollowups': 3,
    'schedules.defaultFollowupTemplate':
      '⏰ *[{count}/{max}]* Pengingat *{title}* — Halo *{name}*, mohon segera ditindaklanjuti. Balas pesan ini jika sudah selesai.',
    'schedules.defaultConfirmedTemplate':
      '✅ *{title}* telah dikonfirmasi · Terima kasih, *{name}*!',
  },
  secrets: {
    'botHealth.alertWebhookUrl': { configured: true, hint: 'https://hooks.example.com/…' },
  },
  status: {
    menaraSyncConfigured: true,
  },
}

const API_KEYS = {
  keys: [
    {
      id: 'key-1',
      name: 'Suaraku Prod',
      keyPrefix: 'nrk_abc12345',
      scopes: ['read', 'write'],
      appCode: 'suaraku',
      appLabel: 'SUARAKU',
      defaultCallbackUrl: 'https://suaraku.example.com/hook',
      hasWebhookSecret: true,
      webhookSecretUpdatedAt: '2026-08-01T00:00:00.000Z',
      createdAt: '2026-08-01T00:00:00.000Z',
    },
  ],
}

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('settings route (/settings)', () => {
  it('renders tabbed settings, loads live values without exposing secrets, and saves Bot Health settings', async () => {
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys') return jsonResponse(API_KEYS)
        if (url === '/api/v1/settings' && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url === '/api/v1/settings' && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByLabelText, findByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    // All 6 tabs are present.
    expect(await findByRole('tab', { name: /Kesehatan Bot/i })).toBeTruthy()
    expect(await findByRole('tab', { name: /Sinkronisasi Eksternal/i })).toBeTruthy()
    expect(await findByRole('tab', { name: /API Keys/i })).toBeTruthy()
    expect(await findByRole('tab', { name: /Jadwal & Mute/i })).toBeTruthy()
    expect(await findByRole('tab', { name: /Anti-Ban & Wave/i })).toBeTruthy()
    expect(await findByRole('tab', { name: /Personal & Trust/i })).toBeTruthy()

    // Shows redacted hint for configured webhook without exposing raw secret.
    expect(await findByText(/hooks\.example\.com/)).toBeTruthy()

    const modeSelect = (await findByLabelText(/Mode laporan kesehatan/i)) as HTMLSelectElement
    expect(modeSelect.value).toBe('daily')

    fireEvent.change(modeSelect, { target: { value: 'interval_hours' } })
    const intervalInput = (await findByLabelText(/Interval laporan/i)) as HTMLInputElement
    fireEvent.change(intervalInput, { target: { value: '4' } })

    const minOutageInput = (await findByLabelText(/Ambang gangguan minimum/i)) as HTMLInputElement
    fireEvent.change(minOutageInput, { target: { value: '0' } })

    const saveBtn = await findByRole('button', { name: /Simpan Pengaturan/i })
    fireEvent.click(saveBtn)

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'botHealth.reportMode': 'interval_hours',
      'botHealth.reportIntervalHours': 4,
      'botHealth.minOutageMinutes': 0,
    })
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Pengaturan kesehatan bot tersimpan.' }),
      ),
    )
  })

  it('supports External Sync controls, manual holiday sync, preserved API Keys tab, and upcoming tab placeholders', async () => {
    let holidaySyncCalls = 0
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys') return jsonResponse(API_KEYS)
        if (url === '/api/v1/settings' && method === 'GET') return jsonResponse(currentSettings)
        if (url === '/api/v1/settings' && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        if (url === '/api/v1/holidays/sync' && method === 'POST') {
          holidaySyncCalls += 1
          return jsonResponse({ ok: true, count: 16, years: [2026, 2027] })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByText, findByLabelText, findByRole, findByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    // Switch to External Sync tab.
    const syncTab = await findByRole('tab', { name: /Sinkronisasi Eksternal/i })
    fireEvent.mouseDown(syncTab)
    fireEvent.click(syncTab)

    expect(await findByText(/Menara Sync/i)).toBeTruthy()
    expect(await findByText(/Terkonfigurasi/i)).toBeTruthy()

    // Edit holidayApiUrl and save External Sync settings.
    const holidayUrlInput = (await findByLabelText(/URL API Hari Libur/i)) as HTMLInputElement
    expect(holidayUrlInput.value).toBe('https://libur.deno.dev/api')
    fireEvent.change(holidayUrlInput, {
      target: { value: 'https://api-harilibur.vercel.app/api' },
    })
    fireEvent.click(await findByRole('button', { name: /Simpan Sinkronisasi/i }))
    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'externalSync.holidayApiUrl': 'https://api-harilibur.vercel.app/api',
    })

    const manualSyncBtn = await findByRole('button', { name: /Sinkronisasi Hari Libur Sekarang/i })
    fireEvent.click(manualSyncBtn)
    await waitFor(() => expect(holidaySyncCalls).toBe(1))
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Sinkronisasi hari libur selesai.' }),
      ),
    )

    // Switch to API Keys tab and verify existing table is preserved.
    const keysTab = await findByRole('tab', { name: /API Keys/i })
    fireEvent.mouseDown(keysTab)
    fireEvent.click(keysTab)
    expect((await findAllByText('Suaraku Prod')).length).toBeGreaterThanOrEqual(1)
  })

  it('loads, validates, and saves Schedules & Mute Policy settings', async () => {
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys') return jsonResponse(API_KEYS)
        if (url === '/api/v1/settings' && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url === '/api/v1/settings' && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByLabelText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const scheduleTab = await findByRole('tab', { name: /Jadwal & Mute/i })
    fireEvent.mouseDown(scheduleTab)
    fireEvent.click(scheduleTab)

    const policySelect = (await findByLabelText(/Kebijakan persetujuan #cuti/i)) as HTMLSelectElement
    expect(policySelect.value).toBe('auto_approve')
    const maxDaysInput = (await findByLabelText(/Maksimal durasi mute mandiri/i)) as HTMLInputElement
    expect(maxDaysInput.value).toBe('14')
    const slaInput = (await findByLabelText(/SLA pengiriman reminder/i)) as HTMLInputElement
    expect(slaInput.value).toBe('15')

    fireEvent.change(policySelect, { target: { value: 'admin_approval' } })
    fireEvent.change(maxDaysInput, { target: { value: '7' } })
    fireEvent.change(slaInput, { target: { value: '30' } })

    const saveBtn = await findByRole('button', { name: /Simpan Kebijakan Mute/i })
    fireEvent.click(saveBtn)

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'schedules.muteApprovalPolicy': 'admin_approval',
      'schedules.maxSelfServiceMuteDays': 7,
      'schedules.reminderSlaMinutes': 30,
    })
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Pengaturan jadwal & kebijakan mute tersimpan.' }),
      ),
    )
  })

  it('loads, validates, and saves Anti-Ban & Wave Pool settings', async () => {
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys') return jsonResponse(API_KEYS)
        if (url === '/api/v1/settings' && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url === '/api/v1/settings' && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByLabelText, findByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const antiBanTab = await findByRole('tab', { name: /Anti-Ban & Wave/i })
    fireEvent.mouseDown(antiBanTab)
    fireEvent.click(antiBanTab)

    const waveCapInput = (await findByLabelText(/Kapasitas Wave Pool/i)) as HTMLInputElement
    expect(waveCapInput.value).toBe('20')

    const globalMinInput = (await findByLabelText(/Jeda global minimum/i)) as HTMLInputElement
    const globalMaxInput = (await findByLabelText(/Jeda global maksimum/i)) as HTMLInputElement

    // Reject globalMax < globalMin client-side
    fireEvent.change(globalMinInput, { target: { value: '9000' } })
    fireEvent.change(globalMaxInput, { target: { value: '4000' } })
    const saveBtn = await findByRole('button', { name: /Simpan Anti-Ban/i })
    fireEvent.click(saveBtn)
    expect(await findByText(/harus lebih besar atau sama dengan/i)).toBeTruthy()
    expect(patches.length).toBe(0)

    // Save valid values
    fireEvent.change(waveCapInput, { target: { value: '15' } })
    fireEvent.change(globalMinInput, { target: { value: '5000' } })
    fireEvent.change(globalMaxInput, { target: { value: '9000' } })
    const trustedMinInput = (await findByLabelText(/Jeda minimum per nomor \(terpercaya/i)) as HTMLInputElement
    fireEvent.change(trustedMinInput, { target: { value: '900' } })
    const blastCapInput = (await findByLabelText(/Batas penerima #broadcast/i)) as HTMLInputElement
    fireEvent.change(blastCapInput, { target: { value: '50' } })
    const ttlInput = (await findByLabelText(/TTL blokir ack 463/i)) as HTMLInputElement
    fireEvent.change(ttlInput, { target: { value: '48' } })

    fireEvent.click(saveBtn)

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'antiBan.waveCapacity': 15,
      'antiBan.globalMinDelayMs': 5000,
      'antiBan.globalMaxDelayMs': 9000,
      'antiBan.perPhoneTrustedMinMs': 900,
      'antiBan.blastMaxRecipients': 50,
      'antiBan.reachoutBlockTtlHours': 48,
    })
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Pengaturan Anti-Ban & Wave Pool tersimpan.' }),
      ),
    )
  })

  it('creates per-app API key profile with one-time secret reveal, rotates webhook secret, and saves gateway settings', async () => {
    const patches: Array<Record<string, unknown>> = []
    const createdPayloads: Array<Record<string, unknown>> = []
    let rotateCalls = 0
    let currentSettings = structuredClone(INITIAL_SETTINGS)
    const keysList = structuredClone(API_KEYS.keys)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys' && method === 'GET') {
          return jsonResponse({ keys: keysList })
        }
        if (url === '/api/v1/api-keys' && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          createdPayloads.push(parsed)
          const row = {
            id: 'key-menara',
            name: String(parsed.name ?? ''),
            keyPrefix: 'nrk_menara12',
            scopes: ['read', 'write'],
            appCode: String(parsed.appCode ?? 'menara'),
            appLabel: String(parsed.appLabel ?? 'MENARA'),
            defaultCallbackUrl: String(parsed.defaultCallbackUrl ?? ''),
            hasWebhookSecret: true,
            webhookSecretUpdatedAt: '2026-12-20T00:00:00.000Z',
            createdAt: '2026-12-20T00:00:00.000Z',
          }
          keysList.unshift(row)
          return jsonResponse({
            ...row,
            key: 'nrk_menara12_full_api_key_value',
            webhookSecret: 'whsec_menara_initial_secret',
          })
        }
        if (url === '/api/v1/api-keys/key-1/rotate-webhook-secret' && method === 'POST') {
          rotateCalls += 1
          return jsonResponse({
            ok: true,
            id: 'key-1',
            webhookSecret: 'whsec_suaraku_rotated_secret',
            webhookSecretUpdatedAt: '2026-12-20T01:00:00.000Z',
          })
        }
        if (url === '/api/v1/settings' && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url === '/api/v1/settings' && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByRole, findByRole, findByLabelText, findByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    // Switch to Application Profiles & API Keys tab
    const keysTab = await findByRole('tab', { name: /Profil Aplikasi & API Keys/i })
    fireEvent.mouseDown(keysTab)
    fireEvent.click(keysTab)

    // Create a Menara profile
    const createBtn = await findByRole('button', { name: /Buat API Key/i })
    fireEvent.click(createBtn)

    fireEvent.change(await findByLabelText(/^Nama$/i), { target: { value: 'Menara Prod' } })
    fireEvent.change(await findByLabelText(/Kode aplikasi/i), { target: { value: 'menara' } })
    fireEvent.change(await findByLabelText(/Label header/i), { target: { value: 'MENARA' } })
    fireEvent.change(await findByLabelText(/Default Callback URL/i), {
      target: { value: 'https://menara.example.com/webhooks/wa' },
    })

    const submitCreate = await findByRole('button', { name: /^Buat$/i })
    fireEvent.click(submitCreate)

    await waitFor(() => expect(createdPayloads.length).toBe(1))
    expect(createdPayloads[0]).toMatchObject({
      name: 'Menara Prod',
      appCode: 'menara',
      appLabel: 'MENARA',
      defaultCallbackUrl: 'https://menara.example.com/webhooks/wa',
    })
    expect(await findByText('nrk_menara12_full_api_key_value')).toBeTruthy()
    expect(await findByText('whsec_menara_initial_secret')).toBeTruthy()

    // Rotate webhook secret on existing Suaraku Prod key
    const rotateBtns = await findAllByRole('button', { name: /Rotasi webhook secret Suaraku Prod/i })
    fireEvent.click(rotateBtns[0])
    const confirmRotate = await findByRole('button', { name: /Rotasi Secret/i })
    fireEvent.click(confirmRotate)

    await waitFor(() => expect(rotateCalls).toBe(1))
    expect(await findByText('whsec_suaraku_rotated_secret')).toBeTruthy()

    // Save Gateway Notification Settings
    fireEvent.change(await findByLabelText(/SLA notifikasi/i), { target: { value: '20' } })
    fireEvent.change(await findByLabelText(/Panjang pesan maksimum/i), { target: { value: '3000' } })
    fireEvent.change(await findByLabelText(/Maks\. percobaan ulang webhook/i), {
      target: { value: '6' },
    })
    fireEvent.click(await findByRole('button', { name: /Simpan Kebijakan Gateway/i }))

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'gateway.notificationSlaMinutes': 20,
      'gateway.maxMessageLength': 3000,
      'gateway.webhookMaxAttempts': 6,
    })
  })

  it('saves global reminder defaults in Jadwal & Mute tab', async () => {
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.endsWith('/api/v1/auth/me')) return jsonResponse(ADMIN_ME)
        if (url.endsWith('/api/v1/status')) return jsonResponse(STATUS)
        if (url.endsWith('/api/v1/wa/qr')) return jsonResponse(WA_QR)
        if (url.endsWith('/api/v1/api-keys')) return jsonResponse(API_KEYS)
        if (url.endsWith('/api/v1/settings') && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url.endsWith('/api/v1/settings') && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByLabelText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const tab = await findByRole('tab', { name: /Jadwal & Mute/i })
    fireEvent.mouseDown(tab)
    fireEvent.click(tab)

    fireEvent.change(await findByLabelText(/Default mode konfirmasi/i), {
      target: { value: 'keyword' },
    })
    fireEvent.change(await findByLabelText(/Default kata kunci konfirmasi/i), {
      target: { value: 'siap, done' },
    })
    fireEvent.change(await findByLabelText(/Default strategi follow-up/i), {
      target: { value: 'periodic' },
    })
    fireEvent.change(await findByLabelText(/Interval periodik \(menit\)/i), {
      target: { value: '12' },
    })
    fireEvent.change(await findByLabelText(/Default maks follow-up/i), {
      target: { value: '2' },
    })

    fireEvent.click(await findByRole('button', { name: /Simpan Kebijakan Mute/i }))

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'schedules.defaultAckMode': 'keyword',
      'schedules.defaultAckKeywords': ['siap', 'done'],
      'schedules.defaultFollowupStrategy': 'periodic',
      'schedules.defaultFollowupIntervalMinutes': 12,
      'schedules.defaultMaxFollowups': 2,
    })
  })

  it('governs Personal Reminders & Trust Gate settings in Personal & Trust tab', async () => {
    const patches: Array<Record<string, unknown>> = []
    let currentSettings = structuredClone(INITIAL_SETTINGS)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.endsWith('/api/v1/auth/me')) return jsonResponse(ADMIN_ME)
        if (url.endsWith('/api/v1/status')) return jsonResponse(STATUS)
        if (url.endsWith('/api/v1/wa/qr')) return jsonResponse(WA_QR)
        if (url.endsWith('/api/v1/api-keys')) return jsonResponse(API_KEYS)
        if (url.endsWith('/api/v1/settings') && method === 'GET') {
          return jsonResponse(currentSettings)
        }
        if (url.endsWith('/api/v1/settings') && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            settings: Record<string, unknown>
          }
          patches.push(parsed.settings)
          currentSettings = {
            ...currentSettings,
            settings: { ...currentSettings.settings, ...parsed.settings },
          }
          return jsonResponse({ ...currentSettings, changedKeys: Object.keys(parsed.settings) })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByLabelText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const tab = await findByRole('tab', { name: /Personal & Trust/i })
    fireEvent.mouseDown(tab)
    fireEvent.click(tab)

    fireEvent.click(await findByLabelText(/Aktifkan fitur Pengingat Pribadi/i))
    fireEvent.change(await findByLabelText(/Kuota aktif per pegawai/i), {
      target: { value: '7' },
    })
    fireEvent.change(await findByLabelText(/Maks follow-up pribadi/i), {
      target: { value: '1' },
    })
    fireEvent.change(await findByLabelText(/Ambang jeda otomatis/i), {
      target: { value: '4' },
    })

    fireEvent.click(
      await findByRole('button', { name: /Simpan Pengingat Pribadi & Trust Gate/i }),
    )

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      'personalReminders.enabled': false,
      'personalReminders.maxActivePerUser': 7,
      'personalReminders.maxFollowups': 1,
      'personalReminders.unansweredAutoPauseThreshold': 4,
    })
  })
})
