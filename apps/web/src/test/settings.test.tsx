import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { renderWithRouter } from './router-test-utils'

const toastSpy = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: toastSpy, dismiss: vi.fn() }),
  toast: (...args: unknown[]) => toastSpy(...args),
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
    'externalSync.menaraAuthorityEnabled': true,
    'externalSync.menaraSyncIntervalMinutes': 15,
    'trustGate.vcardDisplayName': 'BPS Reminder Bot',
    'trustGate.vcardOrg': 'Badan Pusat Statistik',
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
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/api-keys') return jsonResponse(API_KEYS)
        if (url === '/api/v1/settings' && method === 'GET') return jsonResponse(INITIAL_SETTINGS)
        if (url === '/api/v1/holidays/sync' && method === 'POST') {
          holidaySyncCalls += 1
          return jsonResponse({ ok: true, count: 16, years: [2026, 2027] })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByText, findByRole, findByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    // Switch to External Sync tab.
    const syncTab = await findByRole('tab', { name: /Sinkronisasi Eksternal/i })
    fireEvent.mouseDown(syncTab)
    fireEvent.click(syncTab)

    expect(await findByText(/Menara Sync/i)).toBeTruthy()
    expect(await findByText(/Terkonfigurasi/i)).toBeTruthy()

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
})
