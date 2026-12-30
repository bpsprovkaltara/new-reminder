import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  document.cookie = 'web_csrf=; Max-Age=0'
  vi.unstubAllGlobals()
})

describe('auth guard', () => {
  beforeEach(() => {
    document.cookie = 'web_csrf=test'
  })

  it('loads /login from the server for visitors without a session, so SSO can check silently', async () => {
    document.cookie = 'web_csrf=; Max-Age=0'
    stubRoutes({
      '/api/v1/auth/me': { status: 401, body: { error: 'unauthorized' } },
    })
    const { router } = renderWithRouter({ initialEntries: ['/schedule'] })
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(undefined)

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          href: '/login?redirect=%2Fschedule',
          reloadDocument: true,
        }),
      ),
    )
  })

  it('stays in the app when session cookies remain, so a failing /me cannot loop with /login', async () => {
    stubRoutes({ '/api/v1/auth/me': { status: 500 } })
    const { router } = renderWithRouter({ initialEntries: ['/schedule'] })

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/login'),
    )
    expect(router.state.location.search).toEqual({ redirect: '/schedule' })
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

  it('redirects an authenticated non-admin api key away from admin-only pages', async () => {
    stubRoutes({
      '/api/v1/auth/me': { body: { kind: 'apiKey', keyId: 'k1' } },
    })
    const { router } = renderWithRouter({ initialEntries: ['/audit'] })

    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'))
  })

  it('lets an authenticated admin reach an admin-only page', async () => {
    stubRoutes({
      '/api/v1/auth/me': { body: ADMIN_ME },
      '/api/v1/status': { body: STATUS },
      '/api/v1/audit-logs': { body: { logs: [] } },
    })
    const { findByRole, findByText } = renderWithRouter({
      initialEntries: ['/audit'],
    })

    expect(await findByRole('heading', { name: 'Audit Log' })).toBeTruthy()
    expect(await findByText('Log perubahan sistem')).toBeTruthy()
  })

  it('shows the session pending screen while the session loads', async () => {
    let resolveMe: (r: Response) => void = () => {}
    const mePromise = new Promise<Response>((resolve) => {
      resolveMe = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        if (url === '/api/v1/auth/me') return mePromise
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )
    const { findByText, router } = renderWithRouter({
      initialEntries: ['/schedule'],
    })

    expect(await findByText('Memuat sesi dashboard…')).toBeTruthy()

    resolveMe(jsonResponse({ error: 'unauthorized' }, 401))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/login'),
    )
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
    fireEvent.click(await findByRole('button', { name: 'Masuk' }))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/schedule'),
    )
  })

  it.each([
    [401, 'Email atau password salah. Coba lagi.'],
    [429, 'Terlalu banyak percobaan. Tunggu sebentar.'],
    [500, 'Belum bisa masuk. Periksa koneksi, lalu coba lagi.'],
  ])('explains a login refused with %i and stays on /login', async (status, message) => {
    stubRoutes({
      '/api/v1/auth/login': { status, body: { error: 'some_code' } },
      '/api/v1/auth/refresh': { status: 401 },
    })
    const { findByLabelText, findByRole, findByText, router } =
      renderWithRouter({ initialEntries: ['/login'] })

    fireEvent.change(await findByLabelText('Email'), {
      target: { value: 'admin@example.com' },
    })
    fireEvent.change(await findByLabelText('Password'), {
      target: { value: 'wrong' },
    })
    fireEvent.click(await findByRole('button', { name: 'Masuk' }))

    expect(await findByText(message)).toBeTruthy()
    expect(router.state.location.pathname).toBe('/login')
  })
})

describe('landing page', () => {
  afterEach(() => {
    document.cookie = 'web_csrf=; max-age=0; path=/'
  })

  it('greets a visitor without a session and sends no request', async () => {
    const fetchMock = stubRoutes({})
    const { findByRole, router } = renderWithRouter({ initialEntries: ['/'] })

    expect(
      await findByRole('heading', { level: 1, name: 'Biar tidak terlewat' }),
    ).toBeTruthy()
    expect(router.state.location.pathname).toBe('/')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('takes a signed-in admin to the dashboard', async () => {
    document.cookie = 'web_csrf=token; path=/'
    stubRoutes({
      '/api/v1/auth/me': { body: ADMIN_ME },
      '/api/v1/status': { body: STATUS },
    })
    const { router } = renderWithRouter({ initialEntries: ['/'] })

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/dashboard'),
    )
  })

  it('stays open when the session behind the cookie has ended', async () => {
    document.cookie = 'web_csrf=token; path=/'
    stubRoutes({ '/api/v1/auth/me': { status: 401 } })
    const { findByRole, router } = renderWithRouter({ initialEntries: ['/'] })

    expect(
      await findByRole('heading', { level: 1, name: 'Biar tidak terlewat' }),
    ).toBeTruthy()
    expect(router.state.location.pathname).toBe('/')
  })
})
