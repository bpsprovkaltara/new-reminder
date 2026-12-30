import { env } from '../config/env';
import { findAdminRefreshByHash, findAdminUserById, revokeAdminRefreshFamily } from '../db/database';
import { adminFromAccess, COOKIE_ACCESS, COOKIE_REFRESH, hashToken } from './auth';

export function isDocument(request: Request) {
  const { headers } = request;
  return request.method === 'GET' && (headers.get('sec-fetch-dest') ?? 'document') === 'document' &&
    !headers.has('sec-purpose') && !headers.has('purpose') && !headers.has('rsc');
}

export function internalPath(value: string | null): string {
  const base = 'https://app.invalid';
  if (value?.startsWith('/') && value.length <= 1024 && !/^\/[/\\]/.test(value)) {
    const url = URL.parse(value, base);
    if (url?.origin === base && !/^\/(\/|login|auth\/sso|api\/)/i.test(url.pathname)) {
      return url.pathname + url.search + url.hash;
    }
  }
  return '/dashboard';
}

export function redirect(location: string) {
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
}

/** The production server serves /login from the static SPA shell, before Start runs. */
export async function loginRedirect(request: Request) {
  if (!env.ACCOUNTS_SSO_ENABLED || !isDocument(request)) return;
  const { searchParams: query } = new URL(request.url);
  const next = internalPath(query.get('next') ?? query.get('redirect'));
  const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '');
  if (await adminFromAccess(cookies.get(COOKIE_ACCESS))) return redirect(next);
  // The SPA rotates a still-valid refresh on its first /me request.
  const raw = cookies.get(COOKIE_REFRESH);
  const current = raw && await findAdminRefreshByHash(hashToken(raw));
  if (current) {
    const admin = await findAdminUserById(current.adminUserId, current.familyId, !!current.sessionExpiresAt);
    if (admin) return redirect(next);
    await revokeAdminRefreshFamily(current.familyId);
  }
  if (cookies.get('sso_probe') === '1' || ['local', 'logged_out', 'sso_error', 'error'].some((key) => query.has(key))) return;
  return redirect('/auth/sso/start?' + new URLSearchParams({ mode: 'silent', next }));
}
