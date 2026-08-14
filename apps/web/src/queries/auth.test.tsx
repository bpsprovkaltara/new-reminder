import { afterEach, describe, expect, it, vi } from 'vitest'
import { useMe } from './auth'
import { renderWithQueryClient } from './query-test-utils'
import { useEffect } from 'react'

afterEach(() => {
  vi.unstubAllGlobals()
})

function Probe({ onValue }: { onValue: (value: unknown) => void }) {
  const query = useMe()
  useEffect(() => {
    if (query.data) onValue(query.data)
  }, [onValue, query.data])
  return null
}

describe('auth query hooks', () => {
  it('loads the current session through the shared api helper', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ kind: 'admin', id: 'admin-1', email: 'a@b.test' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
    const onValue = vi.fn()
    renderWithQueryClient(<Probe onValue={onValue} />)
    await vi.waitFor(() => expect(onValue).toHaveBeenCalled())
    expect(onValue).toHaveBeenCalledWith({
      kind: 'admin',
      id: 'admin-1',
      email: 'a@b.test',
    })
  })
})
