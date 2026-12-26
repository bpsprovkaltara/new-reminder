import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './router-test-utils'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('renderWithRouter', () => {
  it('mounts the router and resolves the initial entry pathname', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 401)))
    const { router, findByRole } = renderWithRouter({ initialEntries: ['/'] })

    expect(router.state.location.pathname).toBe('/')
    expect(await findByRole('heading', { name: 'Masuk' })).toBeTruthy()
  })

  it('keeps the router location in sync with the memory history', () => {
    const { router } = renderWithRouter({ initialEntries: ['/deliveries'] })

    expect(router.state.location.pathname).toBe('/deliveries')
    expect(router.history.location.pathname).toBe('/deliveries')
  })
})
