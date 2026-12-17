import { describe, expect, it } from 'vitest'
import { dateToIsoDate, isoDateToDate, normalizeTime } from './form-date'

describe('form date helpers', () => {
  it('keeps a local calendar date from shifting a day', () => {
    const local = new Date(2026, 10, 8, 0, 30)
    expect(dateToIsoDate(local)).toBe('2026-11-08')
    expect(dateToIsoDate(local)).not.toBe(local.toISOString().slice(0, 10))
  })

  it('returns null for an empty date string', () => {
    expect(isoDateToDate('')).toBeNull()
  })

  it('drops seconds from a time value', () => {
    expect(normalizeTime('07:25:00')).toBe('07:25')
  })
})
