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

// Own file: after the bulk-delete dialog test in users.test.tsx this click test hangs (cross-test leak, tracked for #80).
describe('users route (/users) pending-invite view', () => {
  it('filters to Menara-linked active cold users when Tampilkan is clicked', async () => {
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
          return jsonResponse({ count: 2 })
        }
        if (url.startsWith('/api/v1/users?')) {
          return jsonResponse({ users: USERS_FIXTURE })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole } = renderWithRouter({ initialEntries: ['/users'] })
    fireEvent.click(await findByRole('button', { name: 'Tampilkan' }))

    await waitFor(() => {
      expect(
        urls.some(
          (u) =>
            u.startsWith('/api/v1/users?') &&
            u.includes('menara=linked') &&
            u.includes('active=true') &&
            u.includes('trust=cold'),
        ),
      ).toBe(true)
    })
  })
})
