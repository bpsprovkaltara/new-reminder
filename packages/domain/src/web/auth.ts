import { createHash, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import * as db from '../db/database';
import { HttpError } from './http';
import { hasReadScope, hasWriteScope, parseScopes } from './auth-helpers';

export const COOKIE_ACCESS = 'web_access';
export const COOKIE_REFRESH = 'web_refresh';
export const COOKIE_CSRF = 'web_csrf';

export type WebAuth =
  | { kind: 'admin'; adminId: string; email: string }
  | {
      kind: 'apiKey';
      keyId: string;
      scopes: string[];
      appCode?: string | null;
      appLabel?: string | null;
      defaultCallbackUrl?: string | null;
      botId?: string | null;
    };

/** Whom the audit log names for a change. */
export function auditActor(auth: WebAuth): { actorAdminId: string | null; actorApiKeyId: string | null } {
  return auth.kind === 'admin'
    ? { actorAdminId: auth.adminId, actorApiKeyId: null }
    : { actorAdminId: null, actorApiKeyId: auth.keyId };
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function assertWebSecrets(): void {
  // Refresh tokens are opaque random bytes stored as SHA-256 hashes (not JWTs),
  // so only the access-token signing secret is required here.
  if (env.WEB_JWT_ACCESS_SECRET.trim().length < 32) {
    throw new Error('WEB_JWT_ACCESS_SECRET must be at least 32 characters');
  }
}

export function signAccess(adminId: string, email: string, sessionExpiresAt: Date | null = null, familyId?: string): string {
  const expires = Math.floor(Date.now() / 1000) + env.WEB_ACCESS_TOKEN_TTL_SECONDS;
  const exp = sessionExpiresAt ? Math.min(expires, Math.floor(sessionExpiresAt.getTime() / 1000)) : expires;
  return jwt.sign(
    { sub: adminId, email, typ: 'access', exp, familyId, authMethod: sessionExpiresAt ? 'sso' : 'password' },
    env.WEB_JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
    },
  );
}

export function verifyAccessToken(token: string) {
  try {
    const p = jwt.verify(token, env.WEB_JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    }) as jwt.JwtPayload;
    if (
      p.typ !== 'access' ||
      typeof p.sub !== 'string' ||
      typeof p.email !== 'string'
    )
      return null;
    return { sub: p.sub, email: p.email, familyId: typeof p.familyId === 'string' ? p.familyId : undefined, sso: p.authMethod === 'sso' };
  } catch {
    return null;
  }
}

export async function adminFromAccess(token?: string | null) {
  const claims = token && verifyAccessToken(token);
  if (!claims) return null;
  // Pre-cutover access JWTs have no family to revoke. Rollback must not resurrect them.
  if (!claims.familyId && (env.ACCOUNTS_SSO_ENABLED || await db.hasSsoCutover())) return null;
  const admin = await db.findAdminUserById(claims.sub, claims.familyId, claims.sso);
  if (!admin && claims.familyId) await db.revokeAdminRefreshFamily(claims.familyId);
  return admin;
}

export type PresentedCredentials = {
  authorization: string | null | undefined;
  apiKey: string | null | undefined;
  accessCookie: string | undefined;
};

/** Who is calling. A presented API key decides on its own, even next to a valid admin session. */
export async function authenticate({ authorization, apiKey, accessCookie }: PresentedCredentials): Promise<WebAuth> {
  const key = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : apiKey;
  if (key && key.length > 10) {
    const row = await db.verifyApiKeyRaw(key);
    if (!row) throw new HttpError(401, 'invalid_api_key');
    return {
      kind: 'apiKey',
      keyId: row.id,
      scopes: parseScopes(row.scopes),
      appCode: row.appCode ?? null,
      appLabel: row.appLabel ?? null,
      defaultCallbackUrl: row.defaultCallbackUrl ?? null,
      botId: row.botId ?? null,
    };
  }
  if (!accessCookie) throw new HttpError(401, 'unauthorized');
  const admin = await adminFromAccess(accessCookie);
  if (!admin) throw new HttpError(401, 'invalid_token');
  return { kind: 'admin', adminId: admin.id, email: admin.email };
}

export function assertCanRead(auth: WebAuth): void {
  if (auth.kind === 'apiKey' && !hasReadScope(auth.scopes)) throw new HttpError(403, 'forbidden');
}

/** A cookie travels on its own, so an admin must also echo the CSRF cookie in a header; a key is sent on purpose. */
export function assertCanWrite(auth: WebAuth, csrf: { cookie: string | undefined; header: string | null | undefined }): void {
  if (auth.kind === 'apiKey') {
    if (!hasWriteScope(auth.scopes)) throw new HttpError(403, 'forbidden');
    return;
  }
  const cookie = Buffer.from(csrf.cookie ?? '');
  const header = Buffer.from(csrf.header ?? '');
  if (cookie.length === 0 || cookie.length !== header.length || !timingSafeEqual(cookie, header)) {
    throw new HttpError(403, 'csrf_required');
  }
}
