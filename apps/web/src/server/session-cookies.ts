import { deleteCookie, getCookie, setCookie } from '@tanstack/react-start/server'
import { env } from '@new-reminder/domain/config/env'
import { COOKIE_ACCESS, COOKIE_CSRF, COOKIE_REFRESH } from '@new-reminder/domain/web/auth'
import type { SessionTokens } from '@new-reminder/domain/services/admin-session.service'

const options = () => ({ path: '/', sameSite: 'lax' as const, secure: env.WEB_COOKIE_SECURE })

export const ssoSecure = () => env.WEB_PUBLIC_URL.startsWith('https:')
export const hintName = () => (ssoSecure() ? '__Secure-sso_hint' : 'sso_hint')

function clearHint() {
  if (getCookie(hintName())) deleteCookie(hintName(), { ...options(), secure: ssoSecure(), httpOnly: true })
}

export function setSessionCookies({ access, refresh, csrf, sessionExpiresAt }: SessionTokens): void {
  if (!sessionExpiresAt) clearHint()
  const remaining = sessionExpiresAt ? Math.max(0, Math.floor((sessionExpiresAt.getTime() - Date.now()) / 1000)) : Infinity
  const session = { ...options(), maxAge: Math.min(remaining, env.WEB_REFRESH_TOKEN_TTL_SECONDS) }
  setCookie(COOKIE_ACCESS, access, { ...options(), httpOnly: true, maxAge: Math.min(remaining, env.WEB_ACCESS_TOKEN_TTL_SECONDS) })
  setCookie(COOKIE_REFRESH, refresh, { ...session, httpOnly: true })
  // The dashboard reads this one, to echo it in x-csrf-token.
  setCookie(COOKIE_CSRF, csrf, session)
}

export function clearSessionCookies(): void {
  clearHint()
  for (const name of [COOKIE_ACCESS, COOKIE_REFRESH, COOKIE_CSRF]) deleteCookie(name, options())
}
