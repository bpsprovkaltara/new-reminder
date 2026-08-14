import { act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryKeys } from '../lib/query-keys'
import { renderHookWithQueryClient } from './query-test-utils'
import { useCreateReminder } from './reminders'
import { useClearReachOutBlock, useDeleteHoliday } from './operations'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mutation hooks', () => {
  it('useDeleteHoliday sends DELETE with CSRF header and invalidates the holidays key', async () => {
    document.cookie = 'web_csrf=test-csrf-token'
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const { client, result } = renderHookWithQueryClient(() =>
      useDeleteHoliday('2026-01-01'),
    )
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    await act(async () => {
      await result.current.mutateAsync()
    })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/holidays/2026-01-01',
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'include',
        headers: expect.objectContaining({ 'x-csrf-token': 'test-csrf-token' }),
      }),
    )
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.holidays,
    })
    document.cookie = 'web_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  })

  it('useCreateReminder posts the payload and invalidates reminders + overview', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const { client, result } = renderHookWithQueryClient(() =>
      useCreateReminder(),
    )
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    await act(async () => {
      await result.current.mutateAsync({
        id: 'r1',
        title: 'Pagi',
        time: '07:00',
        days: [1, 2],
        messageTemplate: 'hi',
        target: 'all_active',
        teamId: null,
      })
    })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/reminders')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toMatchObject({ id: 'r1', days: [1, 2] })
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.reminders.all,
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.overview })
  })

  it('useClearReachOutBlock invalidates reachout blocks and overview', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const { client, result } = renderHookWithQueryClient(() =>
      useClearReachOutBlock('62800000000'),
    )
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    await act(async () => {
      await result.current.mutateAsync()
    })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/ops/reachout-blocks/62800000000',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.reachoutBlocks,
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.overview })
  })
})
