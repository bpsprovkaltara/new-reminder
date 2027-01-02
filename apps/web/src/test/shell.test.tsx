import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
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
const WA_QR = {
  connected: true,
  qr: null,
  dataUrl: null,
  generatedAt: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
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

function stubRoutes(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : String(input)
      if (!(url in routes)) return jsonResponse({ error: 'Not Found' }, 404)
      return jsonResponse(routes[url])
    }),
  )
}

const SHELL_ROUTES = {
  '/api/v1/auth/me': ADMIN_ME,
  '/api/v1/status': STATUS,
  '/api/v1/overview': OVERVIEW,
  '/api/v1/ops/reachout-blocks': { blocks: [] },
  '/api/v1/wa/qr': WA_QR,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('authenticated shell', () => {
  it('shows the navigation group titles', async () => {
    stubRoutes(SHELL_ROUTES)
    const { findAllByText } = renderWithRouter({
      initialEntries: ['/dashboard'],
    })

    expect(await findAllByText('Pemantauan')).not.toHaveLength(0)
    expect(await findAllByText('Operasional')).not.toHaveLength(0)
  })

  it('navigates to a sidebar item inside the shell', async () => {
    stubRoutes({
      ...SHELL_ROUTES,
      '/api/v1/schedule/today': { date: '2026-08-15', reminders: [] },
    })
    const { findAllByRole, findByText, router } = renderWithRouter({
      initialEntries: ['/dashboard'],
    })

    await findByText('Pengguna aktif')
    const scheduleLink = (await findAllByRole('link', { name: 'Jadwal' }))[0]
    fireEvent.click(scheduleLink)

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/schedule'),
    )
    expect(await findByText('Hari ini')).toBeTruthy()
  })

  it('logs out through the server route that also ends the Accounts session', async () => {
    stubRoutes(SHELL_ROUTES)
    const { findByRole } = renderWithRouter({
      initialEntries: ['/dashboard'],
    })

    const account = await findByRole('button', { name: /admin@example\.com/ })
    fireEvent.keyDown(account, { key: 'Enter' })
    const logout = await findByRole('menuitem', { name: 'Keluar' })
    expect(logout.getAttribute('href')).toBe('/auth/sso/logout')
  })

  it('tolerates a status response without pairing', async () => {
    stubRoutes({
      ...SHELL_ROUTES,
      '/api/v1/status': {
        whatsapp: 'connected',
        reconnectAttempts: 0,
        adminPhone: null,
      },
    })
    const { findByRole } = renderWithRouter({ initialEntries: ['/dashboard'] })

    expect(
      await findByRole('button', { name: 'Status WhatsApp: Tersambung' }),
    ).toBeTruthy()
  })

  it('renders 0 for SENT when deliveryCounts has no SENT key', async () => {
    stubRoutes({ ...SHELL_ROUTES })
    const { findByText, queryByText } = renderWithRouter({
      initialEntries: ['/dashboard'],
    })

    expect(await findByText('0 konfirmasi / 0 terkirim')).toBeTruthy()
    expect(queryByText(/undefined/)).toBeNull()
  })
})
