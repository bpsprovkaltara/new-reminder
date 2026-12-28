import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './router-test-utils'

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
  pairing: {
    enabled: false,
    phone: null,
    code: null,
    generatedAt: null,
  },
}
const OVERVIEW = {
  date: '2026-08-15',
  stats: {
    totalUsers: 10,
    activeUsers: 8,
    onLeaveToday: 1,
    completionSummary: [],
  },
  activeReminders: [],
  inactiveReminderCount: 0,
  totalReminders: 0,
  deliveryCounts: {},
  recentFailures: [],
}

const ROUTES: Record<string, unknown> = {
  '/api/v1/auth/me': ADMIN_ME,
  '/api/v1/status': STATUS,
  '/api/v1/overview': OVERVIEW,
  '/api/v1/ops/reachout-blocks': { blocks: [] },
  '/api/v1/status/wa-qr': {
    connected: true,
    dataUrl: null,
    pairing: { code: null, generatedAt: null },
  },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('overview route (/)', () => {
  it('renders the overview inside the authenticated shell', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const body = ROUTES[url]
        if (body === undefined) return jsonResponse({ error: 'Not Found' }, 404)
        return jsonResponse(body)
      }),
    )
    const { findAllByText, findByText, findByRole } = renderWithRouter({
      initialEntries: ['/dashboard'],
    })

    expect((await findAllByText('Ringkasan')).length).toBeGreaterThanOrEqual(1)
    expect(await findByText('Pengguna aktif')).toBeTruthy()
    expect(
      await findByRole('button', { name: 'Lihat pengiriman' }),
    ).toBeTruthy()
  })
})