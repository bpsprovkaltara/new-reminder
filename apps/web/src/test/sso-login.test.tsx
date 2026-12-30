import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { SSO_CHANNEL_NAME, SSO_ERROR_MESSAGES } from '@new-reminder/shared'
import { renderWithRouter } from './router-test-utils'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

let openSpy: ReturnType<typeof vi.fn>
let closeSpy: ReturnType<typeof vi.fn>
let assignSpy: ReturnType<typeof vi.fn>
let replaceSpy: ReturnType<typeof vi.fn>
const channels: BroadcastChannel[] = []

beforeEach(() => {
  openSpy = vi.fn(() => ({}) as Window)
  closeSpy = vi.fn()
  assignSpy = vi.fn()
  replaceSpy = vi.fn()
  vi.stubGlobal('open', openSpy)
  vi.stubGlobal('close', closeSpy)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      assign: assignSpy,
      replace: replaceSpy,
    },
  })
})

afterEach(() => {
  for (const ch of channels.splice(0)) ch.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('SSO-first /login page', () => {
  it('does not flash the password form while SSO status is loading', async () => {
    let resolveStatus: (r: Response) => void = () => {}
    const statusPromise = new Promise<Response>((resolve) => {
      resolveStatus = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        if (String(input) === '/api/v1/auth/sso/status') return statusPromise
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { queryByLabelText, findByRole } = renderWithRouter({
      initialEntries: ['/login'],
    })

    expect(queryByLabelText('Email')).toBeNull()
    expect(queryByLabelText('Password')).toBeNull()

    resolveStatus(jsonResponse({ enabled: true }))
    expect(
      await findByRole('button', { name: 'Masuk dengan SSO BPS Kaltara' }),
    ).toBeTruthy()
    expect(queryByLabelText('Email')).toBeNull()
    expect(queryByLabelText('Password')).toBeNull()
  })

  it('opens a full tab on SSO click and falls back to same-tab redirect when blocked', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: true } } })
    const { findByRole } = renderWithRouter({
      initialEntries: ['/login?next=%2Fschedule'],
    })

    const btn = await findByRole('button', {
      name: 'Masuk dengan SSO BPS Kaltara',
    })
    fireEvent.click(btn)

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy.mock.calls[0][1]).toBe('_blank')
    expect(openSpy.mock.calls[0].length).toBe(2)
    expect(String(openSpy.mock.calls[0][0])).toMatch(
      /^\/auth\/sso\/start\?mode=tab&rid=[0-9a-f]{32}&next=%2Fschedule$/,
    )

    openSpy.mockReturnValueOnce(null)
    fireEvent.click(btn)
    expect(assignSpy).toHaveBeenCalledWith(
      '/auth/sso/start?mode=redirect&next=%2Fschedule',
    )
  })

  it('accepts success from any requestId, acks it, and navigates to its own sanitized next', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: true } } })
    const { findByRole } = renderWithRouter({
      initialEntries: ['/login?next=%2Faudit'],
    })

    await findByRole('button', { name: 'Masuk dengan SSO BPS Kaltara' })

    const peer = new BroadcastChannel(SSO_CHANNEL_NAME)
    channels.push(peer)
    const acks: unknown[] = []
    peer.onmessage = (ev) => acks.push(ev.data)

    peer.postMessage({
      type: 'sso:done',
      requestId: 'other-tab-rid1',
      ok: true,
      next: '/reminders',
    })

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/audit'))
    expect(acks).toContainEqual({
      type: 'sso:ack',
      requestId: 'other-tab-rid1',
    })
  })

  it('shows errors only for its own requestId and ignores other tabs errors', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: true } } })
    const { findByRole, queryByText, findByText } = renderWithRouter({
      initialEntries: ['/login?next=%2Fschedule'],
    })

    const btn = await findByRole('button', {
      name: 'Masuk dengan SSO BPS Kaltara',
    })
    fireEvent.click(btn)
    const url = new URL(String(openSpy.mock.calls[0][0]), 'https://app.test')
    const myRid = url.searchParams.get('rid')!

    const peer = new BroadcastChannel(SSO_CHANNEL_NAME)
    channels.push(peer)
    const acks: unknown[] = []
    peer.onmessage = (ev) => acks.push(ev.data)

    peer.postMessage({
      type: 'sso:done',
      requestId: 'foreign-rid-99',
      ok: false,
      error: 'no_access',
    })
    await wait(50)
    expect(queryByText(SSO_ERROR_MESSAGES.no_access)).toBeNull()
    expect(acks).toEqual([])

    peer.postMessage({
      type: 'sso:done',
      requestId: myRid,
      ok: false,
      error: 'no_access',
    })
    expect(await findByText(SSO_ERROR_MESSAGES.no_access)).toBeTruthy()
    expect(acks).toContainEqual({ type: 'sso:ack', requestId: myRid })
  })

  it.each([
    ['no_access', SSO_ERROR_MESSAGES.no_access],
    ['sso_denied', SSO_ERROR_MESSAGES.sso_denied],
    ['sso_unavailable', SSO_ERROR_MESSAGES.sso_unavailable],
  ])('renders %s query error message on /login', async (code, message) => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: true } } })
    const { findByText } = renderWithRouter({
      initialEntries: [`/login?sso_error=${code}&next=%2Faudit`],
    })
    expect(await findByText(message)).toBeTruthy()
  })

  it('sanitizes external next/redirect params to /dashboard', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: true } } })
    const { findByRole } = renderWithRouter({
      initialEntries: ['/login?next=https://evil.test/steal'],
    })

    const btn = await findByRole('button', {
      name: 'Masuk dengan SSO BPS Kaltara',
    })
    fireEvent.click(btn)
    expect(String(openSpy.mock.calls[0][0])).toMatch(
      /next=%2Fdashboard$/,
    )
  })

  it('reveals local emergency form when clicking Akses admin darurat', async () => {
    stubRoutes({
      '/api/v1/auth/sso/status': { body: { enabled: true } },
    })
    const { findByRole, findByLabelText } = renderWithRouter({
      initialEntries: ['/login?next=%2Faudit'],
    })

    fireEvent.click(await findByRole('link', { name: 'Akses admin darurat' }))
    expect(await findByLabelText('Email')).toBeTruthy()
    expect(await findByLabelText('Password')).toBeTruthy()
  })

  it('opens local emergency form immediately on ?local=1 without fetching SSO status', async () => {
    const fetchMock = stubRoutes({
      '/api/v1/auth/sso/status': { body: { enabled: true } },
    })
    const { findByLabelText } = renderWithRouter({
      initialEntries: ['/login?local=1'],
    })
    expect(await findByLabelText('Email')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows local form unchanged when SSO is disabled', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { body: { enabled: false } } })
    const { findByLabelText, queryByRole } = renderWithRouter({
      initialEntries: ['/login'],
    })
    expect(await findByLabelText('Email')).toBeTruthy()
    expect(
      queryByRole('button', { name: 'Masuk dengan SSO BPS Kaltara' }),
    ).toBeNull()
  })

  it('falls back to local form when SSO status fails to load', async () => {
    stubRoutes({ '/api/v1/auth/sso/status': { status: 503 } })
    const { findByLabelText } = renderWithRouter({
      initialEntries: ['/login'],
    })
    expect(await findByLabelText('Email')).toBeTruthy()
  })
})

describe('/auth/sso/complete route', () => {
  it('checks the server session before broadcasting success and refuses forged URLs', async () => {
    stubRoutes({ '/api/v1/auth/me': { status: 401, body: { error: 'unauthorized' } } })
    const peer = new BroadcastChannel(SSO_CHANNEL_NAME)
    channels.push(peer)
    const received: unknown[] = []
    peer.onmessage = (ev) => received.push(ev.data)

    renderWithRouter({
      initialEntries: ['/auth/sso/complete?rid=validrid1234&next=%2Faudit'],
    })

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/audit'))
    expect(received).toEqual([])
    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('broadcasts success after verifying session, closes on ack, and shows fallback if kept open', async () => {
    stubRoutes({
      '/api/v1/auth/me': { body: { kind: 'admin', id: 'a1', email: 'a@b.test' } },
    })
    const peer = new BroadcastChannel(SSO_CHANNEL_NAME)
    channels.push(peer)
    peer.onmessage = (ev) => {
      if (ev.data?.type === 'sso:done') {
        peer.postMessage({ type: 'sso:ack', requestId: ev.data.requestId })
      }
    }

    const { findByRole } = renderWithRouter({
      initialEntries: ['/auth/sso/complete?rid=validrid1234&next=%2Faudit'],
    })

    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1))
    expect(
      await findByRole('heading', { name: 'Berhasil masuk' }),
    ).toBeTruthy()
    const link = await findByRole('link', { name: 'Buka di tab ini' })
    expect(link.getAttribute('href')).toBe('/audit')
    expect(replaceSpy).not.toHaveBeenCalled()
  })

  it('continues in-tab after 1 second when no ack arrives', async () => {
    stubRoutes({
      '/api/v1/auth/me': { body: { kind: 'admin', id: 'a1', email: 'a@b.test' } },
    })

    renderWithRouter({
      initialEntries: ['/auth/sso/complete?rid=validrid1234&next=%2Fschedule'],
    })

    await wait(500)
    expect(replaceSpy).not.toHaveBeenCalled()
    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/schedule'), {
      timeout: 2000,
    })
    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('broadcasts error without requiring a session and redirects to /login?sso_error=... if unacked', async () => {
    const fetchMock = stubRoutes({})
    renderWithRouter({
      initialEntries: [
        '/auth/sso/complete?rid=validrid1234&next=%2Fschedule&error=no_access',
      ],
    })

    await waitFor(
      () =>
        expect(replaceSpy).toHaveBeenCalledWith(
          '/login?sso_error=no_access&next=%2Fschedule',
        ),
      { timeout: 2000 },
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(closeSpy).not.toHaveBeenCalled()
  })
})
