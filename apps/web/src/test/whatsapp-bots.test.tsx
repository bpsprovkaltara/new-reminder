import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderWithRouter } from './router-test-utils'

const toastSpy = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: toastSpy, dismiss: vi.fn() }),
  toast: (...args: unknown[]) => toastSpy(...args),
}))

vi.mock('@/components/form-sheet', () => ({
  FormSheet: ({
    open,
    title,
    error,
    submitLabel,
    onSubmit,
    children,
  }: {
    open: boolean
    title: string
    error?: string | null
    submitLabel: string
    onSubmit: (e: React.FormEvent<HTMLFormElement>) => void
    children: ReactNode
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        <form onSubmit={onSubmit}>
          {error ? <p role="alert">{error}</p> : null}
          {children}
          <button type="submit">{submitLabel}</button>
        </form>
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
  whatsapp: 'disconnected',
  reconnectAttempts: 0,
  adminPhone: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}
const WA_QR = {
  connected: false,
  qr: null,
  dataUrl: null,
  generatedAt: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}
const EMPTY_SETTINGS = {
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
    'trustGate.coldContactFooter': '',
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
    'schedules.defaultAckKeywords': ['sudah'],
    'schedules.defaultFollowupStrategy': 'progressive',
    'schedules.defaultFollowupIntervalMinutes': 15,
    'schedules.defaultFollowupIntervals': [5, 8],
    'schedules.defaultMaxFollowups': 3,
    'schedules.defaultFollowupTemplate': 'hi',
    'schedules.defaultConfirmedTemplate': 'ok',
  },
  secrets: {
    'botHealth.alertWebhookUrl': { configured: false, hint: '' },
  },
  status: { menaraSyncConfigured: false },
}

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('settings Akun WhatsApp tab (#117)', () => {
  it('shows bot name, number, enabled state and connection state separately, and refreshes after renaming', async () => {
    let currentBot = {
      id: 'bot_default',
      name: 'Bot Utama',
      phone: '6281111110117',
      enabled: true,
      adminState: 'active' as const,
      isPrimary: true,
      connectionState: 'connecting' as const,
      isReady: false,
      pairedAt: '2026-12-27T08:00:00.000Z',
      createdAt: '2026-12-27T08:00:00.000Z',
      updatedAt: '2026-12-27T08:00:00.000Z',
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/settings') return jsonResponse(EMPTY_SETTINGS)
        if (url === '/api/v1/wa/bots' && method === 'GET') {
          return jsonResponse({ primaryBotId: currentBot.id, bots: [currentBot] })
        }
        if (url === '/api/v1/wa/bots/bot_default' && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { name: string }
          currentBot = { ...currentBot, name: body.name }
          return jsonResponse({ bot: currentBot })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findAllByRole, findAllByText, findByLabelText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const tab = await findByRole('tab', { name: /Akun WhatsApp/i })
    fireEvent.mouseDown(tab)
    fireEvent.click(tab)

    // Shows name, number, enabled state (Aktif), primary badge (Utama), and connection state (Menyambungkan) separately.
    expect((await findAllByText('Bot Utama')).length).toBeGreaterThan(0)
    expect((await findAllByText('6281111110117')).length).toBeGreaterThan(0)
    expect((await findAllByText('Aktif')).length).toBeGreaterThan(0)
    expect((await findAllByText('Menyambungkan')).length).toBeGreaterThan(0)

    const renameButtons = await findAllByRole('button', { name: /Ubah Nama/i })
    fireEvent.click(renameButtons[0])

    const nameInput = (await findByLabelText(/Nama tampilan bot/i)) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Bot Pelaporan' } })

    const saveBtn = await findByRole('button', { name: /Simpan Nama/i })
    fireEvent.click(saveBtn)

    await waitFor(async () => {
      expect((await findAllByText('Bot Pelaporan')).length).toBeGreaterThan(0)
    })
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Nama akun WhatsApp berhasil diperbarui.' }),
    )
  })
})
