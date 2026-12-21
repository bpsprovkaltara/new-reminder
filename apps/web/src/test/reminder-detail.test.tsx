import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderWithRouter } from './router-test-utils'

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: vi.fn(), dismiss: vi.fn() }),
  toast: vi.fn(),
}))

// Radix Select content is portalled and unreliable in jsdom; render a native <select>
// carrying the trigger's id so labels, values and onValueChange stay under test.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string
    onValueChange?: (v: string) => void
    children: ReactNode
  }) => {
    const trigger = Children.toArray(children).find(
      (c): c is ReactElement<{ id?: string }> => isValidElement(c) && 'id' in (c.props as object),
    )
    return (
      <select id={trigger?.props.id} value={value} onChange={(e) => onValueChange?.(e.target.value)}>
        {children}
      </select>
    )
  },
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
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
    const date = await findByLabelText(/Tanggal \(YYYY-MM-DD\)/i)
    expect(date.tagName).toBe('BUTTON')
    expect(date.textContent).toContain('01 Januari 2026')
    expect(((await findByLabelText(/Mode Konfirmasi/i)) as HTMLSelectElement).value).toBe('inherit')
    expect(((await findByLabelText(/Strategi Follow-up/i)) as HTMLSelectElement).value).toBe('periodic')

    fireEvent.change(await findByLabelText(/Mode Konfirmasi/i), { target: { value: 'keyword' } })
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
