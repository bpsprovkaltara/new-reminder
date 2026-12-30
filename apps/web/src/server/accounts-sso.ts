import { getCookie, getCookies, setCookie } from '@tanstack/react-start/server'
import { env } from '@new-reminder/domain/config/env'
import { loginAdminByMenaraId, logoutAdmin } from '@new-reminder/domain/services/admin-session.service'
import { AccountsUnavailable, accountsConfig, authorize, exchange, seal, unseal } from '@new-reminder/domain/web/accounts-oidc'
import { COOKIE_ACCESS, COOKIE_REFRESH, adminFromAccess, hashToken } from '@new-reminder/domain/web/auth'
import { internalPath, isDocument, redirect } from '@new-reminder/domain/web/sso-navigation'
import { clearSessionCookies, hintName, setSessionCookies, ssoSecure } from './session-cookies'

type Context = {
  next: string
  mode: 'tab' | 'silent' | 'redirect'
  requestId: string
  issuedAt: number
  retried: boolean
}
type Proof = { verifier: string; nonce: string }
type Failure = 'sso_denied' | 'no_access' | 'sso_unavailable'

const prefix = () => (ssoSecure() ? '__Secure-' : '') + 'sso_ctx_'
const contextName = (state: string) => prefix() + state.slice(-16)
const quietErrors = new Set(['login_required', 'interaction_required', 'account_selection_required', 'consent_required'])

function cookie(name: string, value: string, maxAge: number) {
  setCookie(name, value, { httpOnly: true, sameSite: 'lax', secure: ssoSecure(), path: '/', maxAge })
}

function destination(ctx: Context, error?: Failure) {
  const next = internalPath(ctx.next)
  if (ctx.mode === 'tab') {
    return redirect('/auth/sso/complete?' + new URLSearchParams({ rid: ctx.requestId, next, ...(error && { error }) }))
  }
  return redirect(error ? '/login?' + new URLSearchParams({ sso_error: error, next }) : next)
}

async function begin(ctx: Context, signal: AbortSignal) {
  const silent = ctx.mode === 'silent'
  if (silent) cookie('sso_probe', '1', 60)
  // Sealed routing data lets an evicted tab retry. Only its own cookie can redeem the code.
  const state = seal('state', ctx)
  try {
    const { url, verifier, nonce } = await authorize(state, silent, signal)
    const old = Object.keys(getCookies()).filter((key) => key.startsWith(prefix()))
    // Browsers send cookies at the same path oldest first.
    for (const key of old.slice(0, -3)) cookie(key, '', 0)
    cookie(contextName(state), seal(hashToken(state), { verifier, nonce }), 3600)
    return redirect(url)
  } catch {
    return destination(ctx, 'sso_unavailable')
  }
}

export function startSso(request: Request) {
  if (!isDocument(request)) return new Response(null, { status: 204 })
  if (!env.ACCOUNTS_SSO_ENABLED) return redirect('/login?local=1')
  const query = new URL(request.url).searchParams
  const mode = query.get('mode')
  const rid = query.get('rid') ?? ''
  const requestId = mode === 'tab' && /^[a-zA-Z0-9_-]{8,128}$/.test(rid) ? rid : ''
  return begin({
    next: internalPath(query.get('next') ?? query.get('redirect')),
    mode: requestId ? 'tab' : mode === 'silent' ? 'silent' : 'redirect',
    requestId, issuedAt: Date.now(), retried: false,
  }, AbortSignal.timeout(4000))
}

export async function finishSso(request: Request) {
  if (!isDocument(request)) return new Response(null, { status: 204 })
  if (!env.ACCOUNTS_SSO_ENABLED) return redirect('/login?local=1')
  const signal = AbortSignal.timeout(4000)
  const query = new URL(request.url).searchParams
  const state = query.get('state') ?? ''
  const ctx = unseal<Context>('state', state)
  if (!ctx || query.getAll('state').length !== 1) return redirect('/login?sso_error=sso_denied')
  const name = contextName(state)
  const proof = unseal<Proof>(hashToken(state), getCookie(name))
  cookie(name, '', 0)
  if (Date.now() - ctx.issuedAt >= 3600000) return destination(ctx, 'sso_denied')
  const error = query.get('error')
  if (error !== null) {
    if (proof && ctx.mode === 'silent' && quietErrors.has(error)) {
      cookie('sso_probe', '1', 60)
      return redirect('/login?' + new URLSearchParams({ next: internalPath(ctx.next) }))
    }
    return destination(ctx, 'sso_denied')
  }
  const code = query.get('code')
  if (!code || query.getAll('code').length !== 1) {
    return destination(ctx, 'sso_denied')
  }
  let identity
  try {
    identity = proof && await exchange(code, proof.verifier, proof.nonce, signal)
  } catch (err) {
    return destination(ctx, err instanceof AccountsUnavailable ? 'sso_unavailable' : 'sso_denied')
  }
  if (!identity) {
    if (await adminFromAccess(getCookie(COOKIE_ACCESS))) {
      cookie('sso_probe', '', 0)
      return destination(ctx)
    }
    return ctx.retried ? destination(ctx, 'sso_denied') : begin({ ...ctx, retried: true, issuedAt: Date.now() }, signal)
  }
  const session = await loginAdminByMenaraId(identity.menaraId)
  if (!session?.tokens.sessionExpiresAt) return destination(ctx, 'no_access')
  cookie('sso_probe', '', 0)
  const { familyId, sessionExpiresAt } = session.tokens
  const remaining = Math.floor((sessionExpiresAt.getTime() - Date.now()) / 1000)
  cookie(hintName(), seal('hint:' + familyId, { idToken: identity.idToken }), remaining)
  setSessionCookies(session.tokens)
  return destination(ctx)
}

export async function logoutSso(request: Request) {
  if (!isDocument(request)) return new Response(null, { status: 204 })
  const site = request.headers.get('sec-fetch-site')
  const referer = URL.parse(request.headers.get('referer') ?? '')
  const fromApp = referer && referer.origin === URL.parse(env.WEB_PUBLIC_URL)?.origin
  if (site ? site !== 'same-origin' && site !== 'none' : !fromApp) return redirect('/')

  const raw = getCookie(COOKIE_REFRESH)
  const current = raw && await logoutAdmin(raw)
  const hint = getCookie(hintName())
  clearSessionCookies()
  cookie('sso_probe', '', 0)
  for (const name of Object.keys(getCookies())) {
    if (name.startsWith(prefix())) cookie(name, '', 0)
  }
  if (env.ACCOUNTS_SSO_ENABLED && current && !current.revokedAt && current.expiresAt > new Date()
      && current.sessionExpiresAt && current.sessionExpiresAt > new Date()) {
    const saved = unseal<{ idToken: string }>('hint:' + current.familyId, hint)
    if (saved) {
      const { app, issuer } = accountsConfig()
      const query = new URLSearchParams({ id_token_hint: saved.idToken, post_logout_redirect_uri: app + '/login' })
      return redirect(issuer + '/oauth2/end-session?' + query)
    }
  }
  return redirect('/login?logged_out=1')
}
