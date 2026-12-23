import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { renderWithRouter } from './router-test-utils'
import { chooseOption } from './select-utils'

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: vi.fn(), dismiss: vi.fn() }),
  toast: vi.fn(),
}))


function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const REMINDER = {
  id: 'rapat_khusus',
  title: 'Rapat Khusus',
  time: '09:00',
  scheduleType: 'once',
  onceDate: '2026-01-01',
  monthlyDayRule: null,
  days: [],
  messageTemplate: 'Halo {name}',
  followupTemplate: null,
  confirmedTemplate: null,
  ackMode: null,
  ackKeywords: null,
  followupStrategy: 'periodic',
  followupIntervalMinutes: 15,
  followupIntervals: null,
  target: 'all_active',
  maxFollowups: 1,
  respectHolidays: true,
  respectWorkingDays: true,
  respectMute: true,
  isActive: true,
}

describe('reminder detail BPS controls', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows loaded date and enums, and saves the same YYYY-MM-DD / enum payload', async () => {
    const patches: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.endsWith('/api/v1/auth/me')) return jsonResponse({ kind: 'admin', email: 'a@example.com' })
        if (url.endsWith('/api/v1/reminders/rapat_khusus') && method === 'PATCH') {
          patches.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
          return jsonResponse({ ok: true })
        }
        if (url.endsWith('/api/v1/reminders/rapat_khusus')) {
          return jsonResponse({ reminder: REMINDER, participants: [] })
        }
        return jsonResponse({}, 200)
      }),
    )

    const { findByLabelText, findByRole } = renderWithRouter({
      initialEntries: ['/reminder/rapat_khusus'],
    })

    // Date trigger is a labelled button showing the loaded day (no timezone shift).
    const date = await findByLabelText(/^Tanggal$/i)
    expect(date.tagName).toBe('BUTTON')
    expect(date.textContent).toContain('01 Januari 2026')
    expect((await findByLabelText(/Mode Konfirmasi/i)).textContent).toBe('Ikuti default global')
    expect((await findByLabelText(/Strategi Follow-up/i)).textContent).toBe('Periodik (periodic)')

    await chooseOption(await findByLabelText(/Mode Konfirmasi/i), 'Kata kunci (keyword)')
    fireEvent.change(await findByLabelText(/Kata kunci konfirmasi/i), { target: { value: 'ok' } })
    fireEvent.click(await findByRole('button', { name: /Simpan perubahan/i }))

    await waitFor(() => expect(patches.length).toBe(1))
    expect(patches[0]).toMatchObject({
      scheduleType: 'once',
      onceDate: '2026-01-01',
      ackMode: 'keyword',
      followupStrategy: 'periodic',
    })
  })
})
