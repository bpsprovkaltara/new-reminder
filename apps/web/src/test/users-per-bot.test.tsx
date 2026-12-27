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

const BOTS_FIXTURE = {
  primaryBotId: 'bot_a',
  bots: [
    {
      id: 'bot_a',
      name: 'Bot Utama A',
      phone: '628111000001',
      status: 'active',
      pairedAt: '2026-12-20T00:00:00.000Z',
      isPrimary: true,
      connected: true,
      reconnectAttempts: 0,
      hasQr: false,
      pairingCode: null,
    },
    {
      id: 'bot_b',
      name: 'Bot Kedua B',
      phone: '628111000002',
      status: 'active',
      pairedAt: '2026-12-21T00:00:00.000Z',
      isPrimary: false,
      connected: true,
      reconnectAttempts: 0,
      hasQr: false,
      pairingCode: null,
    },
  ],
}

const USER_VERIFIED_A = {
  phone: '628555000111',
  name: 'Rina Pegawai',
  role: 'user',
  isActive: true,
  contactTrust: 'verified',
  verifiedAt: '2026-12-20T01:00:00.000Z',
  menaraPegawaiId: 'peg-10',
  reminderPagi: '07:25',
  reminderSore: '16:05',
  hariKerja: [1, 2, 3, 4, 5],
  maxFollowups: 1,
}

const USER_COLD_B = {
  ...USER_VERIFIED_A,
  contactTrust: 'cold',
  verifiedAt: null,
}

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('users route per-bot verification (#122)', () => {
  it('scopes users list, pending invite count, activation link, and single invite by selected bot', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        calls.push({ method, url, body })

        if (url === '/api/v1/auth/me') return jsonResponse({ kind: 'admin', email: 'admin@example.com' })
        if (url === '/api/v1/status') return jsonResponse({ whatsapp: 'connected', reconnectAttempts: 0, adminPhone: null, pairing: { enabled: false, phone: null, code: null, generatedAt: null } })
        if (url === '/api/v1/wa/qr') return jsonResponse({ connected: true, qr: null, dataUrl: null, generatedAt: null, pairing: { enabled: false, phone: null, code: null, generatedAt: null } })
        if (url === '/api/v1/wa/bots') return jsonResponse(BOTS_FIXTURE)
        if (url.startsWith('/api/v1/users/menara-anomalies')) return jsonResponse({ anomalies: [], counts: { missingPhone: 0, phoneConflict: 0 } })
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: url.includes('botId=bot_b') ? 3 : 0 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: url.includes('botId=bot_b') ? [USER_COLD_B] : [USER_VERIFIED_A] })
        }
        if (url === '/api/v1/users/628555000111/activation-invite' && method === 'POST') {
          return jsonResponse({ ok: true, queued: true, phone: '628555000111' })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByText, findAllByText, getByRole, findByRole } = renderWithRouter({
      initialEntries: ['/users'],
    })

    // Initially displays Bot A's activation link and verified status.
    expect(await findByText('https://wa.me/628111000001?text=Halo')).toBeTruthy()
    expect((await findAllByText('Verified contact')).length).toBeGreaterThanOrEqual(1)

    // Switch to Bot B using the Radix Select.
    const trigger = getByRole('combobox', { name: 'Pilih akun WhatsApp' })
    fireEvent.click(trigger)
    const optionB = await findByRole('option', { name: /Bot Kedua B/i })
    fireEvent.click(optionB)

    // Bot B link, pending count (3), and cold badge appear.
    expect(await findByText('https://wa.me/628111000002?text=Halo')).toBeTruthy()
    expect(await findByText(/3 pengguna Menara belum Verified/i)).toBeTruthy()
    expect((await findAllByText('Cold contact')).length).toBeGreaterThanOrEqual(1)

    // Clicking Send Activation Invite sends botId=bot_b.
    const inviteBtns = await waitFor(() => {
      const btns = document.querySelectorAll('button')
      const matches = [...btns].filter((b) => /Send Activation Invite/i.test(b.textContent ?? ''))
      expect(matches.length).toBeGreaterThan(0)
      return matches
    })
    fireEvent.click(inviteBtns[0]!)

    await waitFor(() => {
      const call = calls.find((c) => c.method === 'POST' && c.url === '/api/v1/users/628555000111/activation-invite')
      expect(call?.body).toEqual({ botId: 'bot_b' })
    })
  })
})
