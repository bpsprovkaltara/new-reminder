import { createMiddleware, getRouterInstance } from '@tanstack/react-start'
import { getCookie } from '@tanstack/react-start/server'
import {
  COOKIE_ACCESS,
  COOKIE_CSRF,
  assertCanRead,
  assertCanWrite,
  authenticate,
} from '@new-reminder/domain/web/auth'
import { HttpError, withHttpPolicy } from '@new-reminder/domain/web/http'
import { assertHealthToken } from '@new-reminder/domain/web/health'
import { globalRateLimit, loginRateLimit } from '@new-reminder/domain/web/rate-limit'
import type { WebAuth } from '@new-reminder/domain/web/auth'
import type { RateLimit } from '@new-reminder/domain/web/rate-limit'

declare module '@tanstack/react-start' {
  interface Register {
    /** Passed by the server process (apps/server); absent under `vite dev`. */
    server: { requestContext: { peerAddress: string } | undefined }
  }
}

const policy = (rateLimit: RateLimit | null, isRouted = true) =>
  createMiddleware().server(async ({ request, context, next }) => {
    const { pathname } = new URL(request.url)
    const template = isRouted ? await matchedTemplate(pathname) : undefined
    return withHttpPolicy(
      request,
      { peerAddress: peerAddressOf(context), rateLimit, route: template ?? 'unmatched' },
      async () => {
        if (isRouted && !template) throw new HttpError(404, 'not_found')
        return (await next()).response
      },
    )
  })

/**
 * `/api/v1/users/$phone` as `/api/v1/users/:phone`, the form the metric labels have
 * always had. Undefined for `/USERS/` and `/users/`: Start matches them, but to the
 * API they are other paths.
 */
async function matchedTemplate(pathname: string): Promise<string | undefined> {
  const template: string = (await getRouterInstance()).getMatchedRoutes(pathname)[2]?.fullPath ?? ''
  const expected = template.split('/')
  const actual = pathname.split('/')
  const isExact =
    expected.length === actual.length &&
    expected.every((segment, i) => segment.startsWith('$') || segment === actual[i])
  return isExact ? template.replaceAll('$', ':') : undefined
}

function peerAddressOf(context: { peerAddress?: string } | undefined): string {
  if (context?.peerAddress !== undefined) return context.peerAddress
  if (import.meta.env.DEV) return '127.0.0.1'
  // Without it every client would share one rate limit.
  throw new Error('The server must pass peerAddress in the request context')
}

const open = policy(globalRateLimit)

const signedIn = createMiddleware()
  .middleware([open])
  .server(async ({ request, next }) => {
    const auth = await authenticate({
      authorization: request.headers.get('authorization'),
      apiKey: request.headers.get('x-api-key'),
      accessCookie: getCookie(COOKIE_ACCESS),
    })
    return next({ context: { auth } })
  })

const read = createMiddleware()
  .middleware([signedIn])
  .server(({ context, next }) => {
    assertCanRead(context.auth)
    return next()
  })

const write = createMiddleware()
  .middleware([signedIn])
  .server(({ request, context, next }) => {
    assertCanWrite(context.auth, {
      cookie: getCookie(COOKIE_CSRF),
      header: request.headers.get('x-csrf-token'),
    })
    return next()
  })

function requireAdmin(auth: WebAuth) {
  if (auth.kind !== 'admin') throw new HttpError(403, 'forbidden')
  return auth
}

const adminRead = createMiddleware()
  .middleware([signedIn])
  .server(({ context, next }) => next({ context: { admin: requireAdmin(context.auth) } }))

const adminWrite = createMiddleware()
  .middleware([write])
  .server(({ context, next }) => next({ context: { admin: requireAdmin(context.auth) } }))

const healthToken = createMiddleware()
  .middleware([open])
  .server(({ request, next }) => {
    assertHealthToken(request)
    return next()
  })

/**
 * Who may call a route. Every handler names exactly one of these; it also brings
 * the rate limit, error body, security headers and metric. A route that answers
 * anyone must also be on the list in test/integration/web-route-access.test.ts.
 */
export const access = {
  /** Anyone. */
  public: open,
  /** Anyone, under the stricter login rate limit. */
  login: policy(loginRateLimit),
  /** Anyone, never rate limited: an orchestrator restarts the app when a probe fails. */
  probe: policy(null),
  /** An admin session or any valid API key, whatever its scopes. */
  signedIn,
  /** An admin session, or an API key with the read or write scope. */
  read,
  /** An admin session with its CSRF token, or an API key with the write scope. */
  write,
  /** An admin session; no API key. */
  adminRead,
  /** An admin session with its CSRF token; no API key. */
  adminWrite,
  /** `Authorization: Bearer <HEALTH_TOKEN>`. */
  healthToken,
}

/** For `ANY` on every API route: without it Start answers an unknown method with the dashboard's HTML. */
export const notFound = {
  middleware: [policy(globalRateLimit, false)],
  handler: (): Response => {
    throw new HttpError(404, 'not_found')
  },
}
