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

// Own file: the users.test.tsx suite hangs after its bulk-delete dialog test.
describe('users route (/users) filters', () => {
  function stub(count: number) {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        urls.push(url)
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/users/menara-anomalies')) {
          return jsonResponse(ANOMALIES_FIXTURE)
        }
        if (url.startsWith('/api/v1/users/menara-pending-invite-count')) {
          return jsonResponse({ count })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )
    return urls
  }

  it('clears the selection when a filter changes', async () => {
    const urls = stub(0)
    const { findAllByLabelText, findByRole, queryByText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    fireEvent.click((await findAllByLabelText('Pilih Siti Terverifikasi'))[0])
    expect(await findByRole('button', { name: 'Aktifkan' })).toBeTruthy()
    expect(queryByText('1 dipilih')).toBeTruthy()

    fireEvent.click(await findByRole('button', { name: 'Cold contact' }))

    await waitFor(() => expect(queryByText('1 dipilih')).toBeNull())
    await waitFor(() =>
      expect(urls.some((u) => u.includes('trust=cold'))).toBe(true),
    )
  })

  it('shows Reset only while a filter is active and clears the pending-invite view', async () => {
    stub(2)
    const { findByRole, queryByRole } = renderWithRouter({
      initialEntries: ['/users'],
    })

    fireEvent.click(await findByRole('button', { name: 'Tampilkan' }))
    const reset = await findByRole('button', { name: 'Reset filter' })
    fireEvent.click(reset)

    await waitFor(() =>
      expect(queryByRole('button', { name: 'Reset filter' })).toBeNull(),
    )
    expect(
      (await findByRole('button', { name: 'Semua' })).getAttribute('aria-pressed'),
    ).toBe('true')
  })
})
