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

  it('never displays Bot A QR or pairing code after switching to Bot B while A response is delayed (#119)', async () => {
    const bots = [
      {
        id: 'bot_a',
        name: 'Bot Absensi A',
        phone: null,
        enabled: false,
        adminState: 'pending_pairing' as const,
        isPrimary: true,
        connectionState: 'qr' as const,
        isReady: false,
        pairedAt: null,
        createdAt: '2026-12-27T08:00:00.000Z',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
      {
        id: 'bot_b',
        name: 'Bot Laporan B',
        phone: null,
        enabled: false,
        adminState: 'pending_pairing' as const,
        isPrimary: false,
        connectionState: 'qr' as const,
        isReady: false,
        pairedAt: null,
        createdAt: '2026-12-27T09:00:00.000Z',
        updatedAt: '2026-12-27T09:00:00.000Z',
      },
    ]

    let resolveDelayedA!: (res: Response) => void
    const delayedAPromise = new Promise<Response>((resolve) => {
      resolveDelayedA = resolve
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url === '/api/v1/settings') return jsonResponse(EMPTY_SETTINGS)
        if (url === '/api/v1/wa/bots') return jsonResponse({ primaryBotId: 'bot_a', bots })
        if (url === '/api/v1/wa/bots/bot_a/qr') return delayedAPromise
        if (url === '/api/v1/wa/bots/bot_b/qr') {
          return jsonResponse({
            botId: 'bot_b',
            connected: false,
            qr: 'qr-b',
            dataUrl: null,
            generatedAt: '2026-12-27T09:01:00.000Z',
            pairing: { enabled: true, phone: '6289999990002', code: 'BBBB-2222', generatedAt: '2026-12-27T09:01:00.000Z' },
          })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findAllByRole, findByTestId, queryByText } = renderWithRouter({
      initialEntries: ['/settings'],
    })

    const tab = await findByRole('tab', { name: /Akun WhatsApp/i })
    fireEvent.mouseDown(tab)
    fireEvent.click(tab)

    // Two bots rendered in both desktop & mobile table views: click Pairing on Bot A first, then immediately switch to Bot B.
    const pairingButtons = await findAllByRole('button', { name: /^Pairing$/i })
    // First desktop row is Bot A, second desktop row is Bot B.
    fireEvent.click(pairingButtons[0])
    fireEvent.click(pairingButtons[1])

    // Bot B's pairing code appears.
    expect((await findByTestId('bot-pairing-code')).textContent).toBe('BBBB-2222')

    // Now resolve Bot A's delayed response: Bot A's code MUST NOT overwrite Bot B's view!
    resolveDelayedA(
      jsonResponse({
        botId: 'bot_a',
        connected: false,
        qr: 'qr-a',
        dataUrl: null,
        generatedAt: '2026-12-27T09:00:30.000Z',
        pairing: { enabled: true, phone: '6289999990001', code: 'AAAA-1111', generatedAt: '2026-12-27T09:00:30.000Z' },
      }),
    )

    await waitFor(() => {
      expect(queryByText('AAAA-1111')).toBeNull()
    })
    expect((await findByTestId('bot-pairing-code')).textContent).toBe('BBBB-2222')
  })
})
