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

function stubRoutes(
  routes: Record<string, { status?: number; body?: unknown }>,
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : String(input)
      if (!(url in routes)) {
        return jsonResponse({ error: 'Not Found' }, 404)
      }
      const route = routes[url]
      return jsonResponse(route.body ?? {}, route.status ?? 200)
    },
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('auth guard', () => {
  it('redirects unauthenticated visitors from a protected path to /login', async () => {
    stubRoutes({
      '/api/v1/auth/me': { status: 401, body: { error: 'unauthorized' } },
    })
    const { router } = renderWithRouter({ initialEntries: ['/schedule'] })

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/login'),
    )
    const redirectParam = new URLSearchParams(
      router.state.location.searchStr,
    ).get('redirect')
    expect(redirectParam).toBe('/schedule')
  })

  it('lets an authenticated admin reach the protected page inside the shell', async () => {
    stubRoutes({
      '/api/v1/auth/me': { body: ADMIN_ME },
      '/api/v1/status': { body: STATUS },
      '/api/v1/schedule/today': { body: { date: '2026-08-15', reminders: [] } },
    })
    const { findByText } = renderWithRouter({
      initialEntries: ['/schedule'],
    })

    expect(await findByText('Jadwal (hari aktif)')).toBeTruthy()
    expect(await findByText('Hari ini')).toBeTruthy()
  })

  it('returns to the redirect target after a successful login', async () => {
    stubRoutes({
      '/api/v1/auth/login': { body: { ok: true } },
      '/api/v1/auth/me': { body: ADMIN_ME },
      '/api/v1/status': { body: STATUS },
      '/api/v1/schedule/today': { body: { date: '2026-08-15', reminders: [] } },
    })
    const { findByLabelText, findByRole, router } = renderWithRouter({
      initialEntries: ['/login?redirect=%2Fschedule'],
    })

    fireEvent.change(await findByLabelText('Email'), {
      target: { value: 'admin@example.com' },
    })
    fireEvent.change(await findByLabelText('Password'), {
      target: { value: 'secret' },
    })
    fireEvent.click(await findByRole('button', { name: 'Login' }))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/schedule'),
    )
  })
})