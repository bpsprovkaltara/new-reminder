import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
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
]

const ANOMALIES_FIXTURE = {
  anomalies: [],
  counts: { missingPhone: 0, phoneConflict: 0 },
}

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('users route secondary create menu', () => {
  it('lists manual create and CSV import in the Lainnya menu', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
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
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findByRole, getByRole, queryByRole, findByText } = renderWithRouter({
      initialEntries: ['/users'],
    })

    expect(await findByRole('heading', { name: 'Pengguna' })).toBeTruthy()
    expect(queryByRole('button', { name: 'Tambah User' })).toBeNull()
    expect(queryByRole('button', { name: 'Bulk Add (CSV)' })).toBeNull()

    fireEvent.click(await findByRole('button', { name: 'Lainnya' }))
    expect(await findByRole('button', { name: 'Tambah pengguna manual' })).toBeTruthy()
    expect(getByRole('button', { name: 'Impor CSV' })).toBeTruthy()
    expect(
      await findByText(
        'Untuk akun di luar Menara (layanan/uji). Pegawai dibuat otomatis dari sinkronisasi Menara.',
      ),
    ).toBeTruthy()
  })
})
