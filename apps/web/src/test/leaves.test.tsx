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

afterEach(() => {
  toastSpy.mockClear()
  vi.unstubAllGlobals()
})

describe('leaves / mute windows route (/leaves)', () => {
  it('lists mute windows with source badges and cancels an active mute window', async () => {
    let leaves = [
      {
        id: 101,
        phone: '6281111111111',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        reason: 'Dinas luar',
        status: 'approved',
        source: 'self_service',
      },
      {
        id: 102,
        phone: '6282222222222',
        startDate: '2026-12-20',
        endDate: '9999-12-31',
        reason: 'Menara: CUTI',
        status: 'approved',
        source: 'menara_sync',
      },
    ]
    const cancelCalls: string[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url === '/api/v1/wa/qr') return jsonResponse(WA_QR)
        if (url.startsWith('/api/v1/leaves') && method === 'GET') {
          return jsonResponse({ leaves })
        }
        if (url === '/api/v1/leaves/101/cancel' && method === 'POST') {
          cancelCalls.push(url)
          leaves = leaves.map((l) => (l.id === 101 ? { ...l, status: 'cancelled' } : l))
          return jsonResponse({ ok: true })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByText, findAllByRole, findByRole } = renderWithRouter({
      initialEntries: ['/leaves'],
    })

    expect((await findAllByText('6281111111111')).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText(/Mandiri/i)).length).toBeGreaterThanOrEqual(1)
    expect((await findAllByText(/Menara: CUTI/i)).length).toBeGreaterThanOrEqual(1)

    const cancelButtons = await findAllByRole('button', { name: 'Batalkan cuti' })
    fireEvent.click(cancelButtons[0])

    const confirmBtn = await findByRole('button', { name: /^Batalkan$/i })
    fireEvent.click(confirmBtn)

    await waitFor(() => expect(cancelCalls).toEqual(['/api/v1/leaves/101/cancel']))
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Mute window dibatalkan.' }),
      ),
    )
  })

  it('opens the real Radix Select and filters by source', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : String(input)
        urls.push(url)
        if (url === '/api/v1/auth/me') return jsonResponse(ADMIN_ME)
        if (url === '/api/v1/status') return jsonResponse(STATUS)
        if (url.startsWith('/api/v1/leaves')) return jsonResponse({ leaves: [] })
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )
    const { findByRole, findByText } = renderWithRouter({ initialEntries: ['/leaves'] })
    fireEvent.pointerDown(await findByRole('combobox', { name: /Sumber/ }), { button: 0, ctrlKey: false, pointerType: 'mouse' })
    const option = await findByRole('option', { name: 'Mandiri (#cuti)' })
    fireEvent.pointerUp(option, { pointerType: 'mouse' })
    fireEvent.click(option)
    expect(await findByText('Mandiri (#cuti)', { selector: '[data-slot="select-value"]' })).toBeTruthy()
  })
})
