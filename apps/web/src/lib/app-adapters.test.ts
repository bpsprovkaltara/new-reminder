import { describe, expect, it } from 'vitest'
import {
  activeNavigationId,
  deliveryFilterReset,
  offsetPagination,
  shouldAutoFetchDeliveryFilters,
  toNavigationGroups,
} from './app-adapters'

describe('dashboard adapters', () => {
  it('maps detail routes to their active parent', () => {
    expect(activeNavigationId('reminder')).toBe('reminders')
    expect(activeNavigationId('team')).toBe('teams')
    expect(activeNavigationId('users')).toBe('users')
  })

  it('forms monitoring and operational groups', () => {
    const groups = toNavigationGroups(
      [{ key: 'overview', href: '/', label: 'Ringkasan' }],
      [{ key: 'teams', href: '/teams', label: 'Tim Kerja' }],
    )
    expect(groups.map(({ label }) => label)).toEqual([
      'Pemantauan',
      'Operasional',
    ])
    expect(groups[1]?.items[0]).toMatchObject({ id: 'teams', href: '/teams' })
  })

  it('converts offset pagination to a 1-based DS contract', () => {
    expect(offsetPagination(20, 10, 43)).toEqual({
      page: 3,
      pageSize: 10,
      total: 43,
    })
  })

  it('guards invalid pagination inputs', () => {
    expect(offsetPagination(-3, 0, -1)).toEqual({
      page: 1,
      pageSize: 1,
      total: 0,
    })
  })

  it('resets every delivery filter and marks the committed reset for refetch', () => {
    expect(deliveryFilterReset()).toEqual({
      date: '',
      status: '',
      reminderId: '',
      phone: '',
      resetVersion: 1,
    })
    expect(shouldAutoFetchDeliveryFilters(true)).toBe(false)
    expect(shouldAutoFetchDeliveryFilters(false)).toBe(true)
  })
})
