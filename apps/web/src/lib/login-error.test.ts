import { describe, expect, it } from 'vitest'
import { ApiError } from '../api'
import { loginErrorMessage } from './login-error'

describe('loginErrorMessage', () => {
  it('turns a 401 into a plain wrong-credentials message', () => {
    const err = new ApiError('401: {"error":"invalid_credentials"}', 401, {
      error: 'invalid_credentials',
    })
    expect(loginErrorMessage(err)).toBe(
      'Email atau password salah. Silakan coba lagi.',
    )
  })

  it('explains the login rate limit', () => {
    expect(loginErrorMessage(new ApiError('429: {}', 429, {}))).toContain(
      'Terlalu banyak percobaan',
    )
  })

  it('keeps other errors as they are', () => {
    expect(loginErrorMessage(new ApiError('500: {}', 500, {}))).toBe('500: {}')
    expect(loginErrorMessage(new Error('Jaringan terputus'))).toBe(
      'Jaringan terputus',
    )
    expect(loginErrorMessage('aneh')).toBe('aneh')
  })
})
