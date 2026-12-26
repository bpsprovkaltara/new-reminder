import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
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
const SKIPPED_DELIVERY = {
  id: 'd1',
  date: '2026-08-15',
  status: 'SKIPPED',
  phone: '6281200000001',
  reminderId: 'r1',
  slotTime: '08:00',
  createdAt: '2026-08-15T01:00:00.000Z',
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

const BASE_ROUTES = {
  '/api/v1/auth/me': { body: ADMIN_ME },
  '/api/v1/status': { body: STATUS },
  '/api/v1/reminders': { body: { reminders: [{ id: 'r1' }] } },
  '/api/v1/deliveries?take=50': {
    body: { items: [SKIPPED_DELIVERY], nextCursor: null },
  },
  '/api/v1/deliveries?take=50&status=SKIPPED': {
    body: { items: [SKIPPED_DELIVERY], nextCursor: null },
  },
  '/api/v1/deliveries?take=50&status=FAILED': {
    body: { items: [], nextCursor: null },
  },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('deliveries route', () => {
  it('parses the search params from the URL', async () => {
    const fetchMock = stubRoutes(BASE_ROUTES)
    const { router, findAllByText, getAllByText } = renderWithRouter({
      initialEntries: ['/deliveries?status=SKIPPED&foo=bar'],
    })

    await findAllByText('Dilewati')
    await waitFor(() =>
      expect(getAllByText('Dilewati').length).toBeGreaterThanOrEqual(2),
    )
    await waitFor(() =>
      expect(router.state.location.search.status).toBe('SKIPPED'),
    )
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes('status=SKIPPED'),
      ),
    ).toBe(true)
  })

  it('updates the URL when a filter changes', async () => {
    const fetchMock = stubRoutes(BASE_ROUTES)
    const { router } = renderWithRouter({
      initialEntries: ['/deliveries'],
    })

    await router.navigate({
      to: '/deliveries',
      search: { status: 'FAILED' },
    })

    await waitFor(() =>
      expect(router.state.location.searchStr).toContain('status=FAILED'),
    )
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes('status=FAILED'),
        ),
      ).toBe(true),
    )
  })

  it('initializes the phone filter from a deep link', async () => {
    stubRoutes(BASE_ROUTES)
    const { findByLabelText } = renderWithRouter({
      initialEntries: ['/deliveries?phone=6281299999999'],
    })

    const input = (await findByLabelText('Nomor')) as HTMLInputElement
    expect(input.value).toBe('6281299999999')
  })

  it('applies every filter branch from the URL via auto-fetch', async () => {
    const fetchMock = stubRoutes({
      ...BASE_ROUTES,
      '/api/v1/deliveries?take=50&date=2026-08-15&status=SKIPPED&reminderId=r1&phone=6281200000001':
        { body: { items: [SKIPPED_DELIVERY], nextCursor: null } },
    })
    renderWithRouter({
      initialEntries: [
        '/deliveries?date=2026-08-15&status=SKIPPED&reminderId=r1&phone=6281200000001',
      ],
    })

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes(
            'date=2026-08-15&status=SKIPPED&reminderId=r1&phone=6281200000001',
          ),
        ),
      ).toBe(true),
    )
  })

  it('clicking a status chip updates the URL', async () => {
    stubRoutes(BASE_ROUTES)
    const { router, findByText, getByText } = renderWithRouter({ initialEntries: ['/deliveries'] })
    await findByText('1 catatan')
    fireEvent.click(getByText('Gagal', { selector: 'button' }))
    await waitFor(() => expect(router.state.location.search.status).toBe('FAILED'))
  })

  it('applies the phone filter when Terapkan submits the form', async () => {
    const url = '/api/v1/deliveries?take=50&phone=6281200000001'
    const fetchMock = stubRoutes({
      ...BASE_ROUTES,
      [url]: { body: { items: [SKIPPED_DELIVERY], nextCursor: null } },
    })
    const { router, findByText, getByLabelText, getByRole } = renderWithRouter({
      initialEntries: ['/deliveries'],
    })
    await findByText('1 catatan')
    fireEvent.change(getByLabelText('Nomor'), { target: { value: '6281200000001' } })
    const submit = getByRole('button', { name: 'Terapkan' })
    expect(submit.getAttribute('type')).toBe('submit')
    expect(fetchMock.mock.calls.some(([input]) => String(input) === url)).toBe(false)
    fireEvent.click(submit)
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([input]) => String(input) === url)).toBe(true),
    )
    await waitFor(() => expect(router.state.location.searchStr).toContain('phone='))
  })

  it('hides Reset without filters and shows it with the status chip pressed from the URL', async () => {
    stubRoutes(BASE_ROUTES)
    const none = renderWithRouter({ initialEntries: ['/deliveries'] })
    await none.findByText('1 catatan')
    expect(none.queryByText('Reset filter') === null).toBe(true)
    expect(none.getByText('Semua', { selector: 'button' }).getAttribute('aria-pressed')).toBe('true')
    cleanup()

    const active = renderWithRouter({ initialEntries: ['/deliveries?status=FAILED'] })
    await active.findByText('Reset filter')
    expect(active.getByText('Gagal', { selector: 'button' }).getAttribute('aria-pressed')).toBe('true')
  })
})
