import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  RouterContextProvider,
  createMemoryHistory,
  createRouter,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { routeTree } from '../routeTree.gen'
import { makeQueryClient } from './query-client'
import { AppLink, renderDashboardLink } from './dashboard-link'

afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ADMIN_ME = { kind: 'admin', email: 'admin@example.com' }

function renderInRouter(
  children: ReactNode,
  { queryClient }: { queryClient?: QueryClient } = {},
) {
  const client = queryClient ?? makeQueryClient()
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
    context: { queryClient: client },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <RouterContextProvider router={router}>{children}</RouterContextProvider>
    </QueryClientProvider>,
  )
  return { router, ...view }
}

describe('renderDashboardLink', () => {
  it('renders an anchor carrying the item href and prevents default navigation', () => {
    render(
      <>{renderDashboardLink({ id: 'schedule', label: 'Jadwal', href: '/schedule' }, 'Jadwal')}</>,
    )

    const anchor = screen.getByRole('link', { name: 'Jadwal' })
    expect(anchor.getAttribute('href')).toBe('/schedule')

    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    })
    anchor.dispatchEvent(clickEvent)
    expect(clickEvent.defaultPrevented).toBe(true)
  })
})

describe('AppLink', () => {
  it('navigates to the href through the router on click', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : String(input)
        if (url === '/api/v1/auth/me') {
          return jsonResponse(ADMIN_ME)
        }
        if (url === '/api/v1/schedule/today') {
          return jsonResponse({ date: '2026-08-15', reminders: [] })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )
    const { router } = renderInRouter(<AppLink href="/schedule">go</AppLink>)

    const anchor = screen.getByRole('link', { name: 'go' })
    anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    )

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/schedule'),
    )
  })

  it('does not navigate when a modifier key is held', async () => {
    const { router } = renderInRouter(<AppLink href="/schedule">go</AppLink>)

    const anchor = screen.getByRole('link', { name: 'go' })
    anchor.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      }),
    )

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(router.state.location.pathname).toBe('/')
  })
})