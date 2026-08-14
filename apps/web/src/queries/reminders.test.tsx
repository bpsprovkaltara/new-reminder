import { afterEach, describe, expect, it, vi } from 'vitest'
import { useReminders } from './reminders'
import { renderWithQueryClient } from './query-test-utils'
import { useEffect } from 'react'

afterEach(() => {
  vi.unstubAllGlobals()
})

function Probe({ onValue }: { onValue: (value: unknown) => void }) {
  const query = useReminders()
  useEffect(() => {
    if (query.data) onValue(query.data)
  }, [onValue, query.data])
  return null
}

describe('reminder query hooks', () => {
  it('normalizes the list envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ reminders: [{ id: 'r1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    const onValue = vi.fn()
    renderWithQueryClient(<Probe onValue={onValue} />)
    await vi.waitFor(() => expect(onValue).toHaveBeenCalled())
    expect(onValue).toHaveBeenCalledWith([{ id: 'r1' }])
  })
})
