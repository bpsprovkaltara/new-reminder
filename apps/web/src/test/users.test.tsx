import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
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

const USERS_FIXTURE = [
  {
    phone: '628111111111',
    name: 'Siti Terverifikasi',
    role: 'user',
    isActive: true,
    contactTrust: 'verified',
    verifiedAt: '2026-12-19T01:00:00.000Z',
    menaraPegawaiId: 'peg-1',
    reminderPagi: '07:25',
    reminderSore: '16:05',
    hariKerja: [1, 2, 3, 4, 5],
    maxFollowups: 1,
  },
  {
    phone: '628222222222',
    name: 'Budi Dingin',
    role: 'user',
    isActive: true,
    contactTrust: 'cold',
    verifiedAt: null,
    menaraPegawaiId: 'peg-2',
    reminderPagi: '07:25',
    reminderSore: '16:05',
    hariKerja: [1, 2, 3, 4, 5],
    maxFollowups: 1,
  },
]

const ANOMALIES_FIXTURE = {
  anomalies: [
    {
      id: 'peg-miss',
      nip: '199001012015030001',
      namaLengkap: 'Pegawai Tanpa HP',
      unitKerja: 'BPS Provinsi',
      status: 'AKTIF',
      nomorHp: null,
      reason: 'missingPhone',
      conflictUserPhone: null,
      conflictMenaraPegawaiId: null,
    },
    {
      id: 'peg-conf',
      nip: '199001012015030002',
      namaLengkap: 'Pegawai Konflik HP',
      unitKerja: 'BPS Kota',
      status: 'AKTIF',
      nomorHp: '081111111111',
      reason: 'phoneConflict',
      conflictUserPhone: '628111111111',
      conflictMenaraPegawaiId: 'peg-1',
    },
  ],
  counts: {
    missingPhone: 1,
    phoneConflict: 1,
  },
}

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('users route (/users)', () => {
  it('displays trust badges, triggers Sync Menara Now, sends activation invite for Cold contact, and shows Menara anomalies panel', async () => {
    const calls: Array<{ method: string; url: string }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        calls.push({ method, url })

        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: 0 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        if (url === '/api/v1/menara/sync' && method === 'POST') {
          return jsonResponse({ ok: true, summary: { mode: 'incremental', roster: 2 } })
        }
        if (url === '/api/v1/users/628222222222/activation-invite' && method === 'POST') {
          return jsonResponse({ ok: true, queued: true, phone: '628222222222' })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByText, findByRole, getAllByRole } = renderWithRouter({
      initialEntries: ['/users'],
    })

    // Trust badges rendered in Users table (DataTable renders desktop + mobile views).
    expect((await findAllByText('Siti Terverifikasi')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('Budi Dingin')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('Verified contact')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('Cold contact')).length).toBeGreaterThanOrEqual(1)

    // Per-user Send Activation Invite button appears only for Cold contact.
    const inviteButtons = getAllByRole('button', { name: /Send Activation Invite/i })
    expect(inviteButtons.length).toBeGreaterThanOrEqual(1)
    fireEvent.click(inviteButtons[0])
    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === 'POST' && c.url === '/api/v1/users/628222222222/activation-invite',
        ),
      ).toBe(true)
    })

    // Sync Menara Now triggers POST /api/v1/menara/sync.
    const syncBtn = await findByRole('button', { name: /Sync Menara Now/i })
    fireEvent.click(syncBtn)
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.url === '/api/v1/menara/sync')).toBe(true)
    })

    // Switch to Anomali Menara tab and inspect missingPhone & phoneConflict rows.
    const anomalyTab = await findByRole('tab', { name: /Anomali Menara \(2\)/i })
    fireEvent.mouseDown(anomalyTab)
    fireEvent.click(anomalyTab)

    expect((await findAllByText('Pegawai Tanpa HP')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('Pegawai Konflik HP')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('missingPhone')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText('phoneConflict')).length).toBeGreaterThanOrEqual(1)
  })

  it('selects users on the current page and bulk-activates them', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        let body: unknown
        if (typeof init?.body === 'string') {
          try {
            body = JSON.parse(init.body)
          } catch {
            body = init.body
          }
        }
        calls.push({ method, url, body })

        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: 0 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        if (url === '/api/v1/users/bulk-action' && method === 'POST') {
          return jsonResponse({
            succeeded: ['628111111111'],
            skipped: [{ phone: '628222222222', reason: 'already_in_state' }],
          })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findAllByLabelText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    const selectSiti = await findAllByLabelText('Pilih Siti Terverifikasi')
    expect(selectSiti.length).toBeGreaterThanOrEqual(1)
    fireEvent.click(selectSiti[0])

    const activateBtn = await findByRole('button', { name: 'Aktifkan' })
    fireEvent.click(activateBtn)

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/v1/users/bulk-action' &&
            JSON.stringify(c.body).includes('activate'),
        ),
      ).toBe(true)
    })

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '1 berhasil, 1 dilewati',
        }),
      )
    })
  })

  it('bulk-invites selected users from the selection bar', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        let body: unknown
        if (typeof init?.body === 'string') {
          try {
            body = JSON.parse(init.body)
          } catch {
            body = init.body
          }
        }
        calls.push({ method, url, body })

        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: 0 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        if (url === '/api/v1/users/bulk-action' && method === 'POST') {
          return jsonResponse({
            succeeded: ['628222222222'],
            skipped: [{ phone: '628111111111', reason: 'already_verified' }],
          })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findAllByLabelText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    const selectBudi = await findAllByLabelText('Pilih Budi Dingin')
    fireEvent.click(selectBudi[0])

    fireEvent.click(await findByRole('button', { name: 'Kirim ulang undangan' }))

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/v1/users/bulk-action' &&
            JSON.stringify(c.body).includes('invite'),
        ),
      ).toBe(true)
    })
  })

  it('confirms before bulk-delete', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        let body: unknown
        if (typeof init?.body === 'string') {
          try {
            body = JSON.parse(init.body)
          } catch {
            body = init.body
          }
        }
        calls.push({ method, url, body })

        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: 0 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        if (url === '/api/v1/users/bulk-action' && method === 'POST') {
          return jsonResponse({
            succeeded: [],
            skipped: [
              { phone: '628111111111', reason: 'menara_linked' },
              { phone: '628222222222', reason: 'menara_linked' },
            ],
          })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByText, findAllByLabelText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    const selectSiti = await findAllByLabelText('Pilih Siti Terverifikasi')
    fireEvent.click(selectSiti[0])

    fireEvent.click(await findByRole('button', { name: 'Hapus' }))
    expect(
      await findByText(/Admin dan pengguna tertaut Menara dilewati/),
    ).toBeTruthy()

    const dialog = (await findByText('Hapus pengguna terpilih?')).closest(
      '[role="dialog"]',
    )
    expect(dialog).toBeTruthy()
    fireEvent.click(within(dialog as HTMLElement).getByRole('button', { name: 'Hapus' }))

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/v1/users/bulk-action' &&
            JSON.stringify(c.body).includes('delete'),
        ),
      ).toBe(true)
    })
  })

  it('shows the pending-invite banner when count is above zero', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count: 2 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, findByText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    expect(
      await findByText(
        '2 pengguna Menara belum Verified dan belum bisa menerima reminder terjadwal.',
      ),
    ).toBeTruthy()
    expect(await findByRole('button', { name: 'Tampilkan' })).toBeTruthy()
  })
})
