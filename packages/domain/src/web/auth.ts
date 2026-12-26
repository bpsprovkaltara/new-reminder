import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import * as db from '../db/database';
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
    };

export type WebRequest = FastifyRequest & { webAuth?: WebAuth };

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

export function setAuthCookies(
  reply: FastifyReply,
  accessToken: string,
  refreshRaw: string,
  csrf: string,
): void {
  const secure = env.WEB_COOKIE_SECURE;
  const base = { path: '/', sameSite: 'lax' as const, secure };
  reply.setCookie(COOKIE_ACCESS, accessToken, {
    ...base,
    httpOnly: true,
    maxAge: env.WEB_ACCESS_TOKEN_TTL_SECONDS,
  });
  reply.setCookie(COOKIE_REFRESH, refreshRaw, {
    ...base,
    httpOnly: true,
    maxAge: env.WEB_REFRESH_TOKEN_TTL_SECONDS,
  });
  reply.setCookie(COOKIE_CSRF, csrf, {
    ...base,
    httpOnly: false,
    maxAge: env.WEB_REFRESH_TOKEN_TTL_SECONDS,
  });
}

export function clearAuthCookies(reply: FastifyReply): void {
  const secure = env.WEB_COOKIE_SECURE;
  const base = { path: '/', sameSite: 'lax' as const, secure };
  reply.clearCookie(COOKIE_ACCESS, base);
  reply.clearCookie(COOKIE_REFRESH, base);
  reply.clearCookie(COOKIE_CSRF, base);
}

export function signAccess(adminId: string, email: string): string {
  return jwt.sign(
    { sub: adminId, email, typ: 'access' },
    env.WEB_JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: env.WEB_ACCESS_TOKEN_TTL_SECONDS,
    },
  );
}

export function verifyAccessToken(
  token: string,
): { sub: string; email: string } | null {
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
    return { sub: p.sub, email: p.email };
  } catch {
    return null;
  }
}

export async function requireAuth(
  req: WebRequest,
  reply: FastifyReply,
): Promise<void> {
  const authHeader = req.headers.authorization;
  const headerKey =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : typeof req.headers['x-api-key'] === 'string'
        ? (req.headers['x-api-key'] as string)
        : undefined;
  if (headerKey && headerKey.length > 10) {
    const row = await db.verifyApiKeyRaw(headerKey);
    if (!row) {
      reply.code(401).send({ error: 'invalid_api_key' });
      return;
    }
    req.webAuth = {
      kind: 'apiKey',
      keyId: row.id,
      scopes: parseScopes(row.scopes),
      appCode: row.appCode ?? null,
      appLabel: row.appLabel ?? null,
      defaultCallbackUrl: row.defaultCallbackUrl ?? null,
    };
    return;
  }
  const access = req.cookies[COOKIE_ACCESS];
  if (!access) {
    reply.code(401).send({ error: 'unauthorized' });
    return;
  }
  const v = verifyAccessToken(access);
  if (!v) {
    reply.code(401).send({ error: 'invalid_token' });
    return;
  }
  req.webAuth = { kind: 'admin', adminId: v.sub, email: v.email };
}

export function requireCsrfForAdmin(
  req: WebRequest,
  reply: FastifyReply,
): boolean {
  if (req.webAuth?.kind !== 'admin') return true;
  const c = req.cookies[COOKIE_CSRF];
  const h = req.headers['x-csrf-token'];
  if (!c || typeof h !== 'string') {
    reply.code(403).send({ error: 'csrf_required' });
    return false;
  }
  const cBuf = Buffer.from(c);
  const hBuf = Buffer.from(h);
  if (cBuf.length !== hBuf.length || !timingSafeEqual(cBuf, hBuf)) {
    reply.code(403).send({ error: 'csrf_required' });
    return false;
  }
  return true;
}

/**
 * Fastify preHandler hooks — structural replacement for the old boolean-returning
 * requireRead/requireWrite that callers had to remember to check manually.
 * Register these via `r.addHook('preHandler', requireReadHook | requireWriteHook)`
 * in an encapsulated scope so protection can't be forgotten on a new route.
 */
export async function requireWriteHook(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  const r = req as WebRequest;
  await requireAuth(r, reply);
  if (reply.sent) return reply;
  if (r.webAuth?.kind === 'apiKey' && !hasWriteScope(r.webAuth.scopes)) {
    reply.code(403).send({ error: 'forbidden' });
    return reply;
  }
  if (r.webAuth?.kind === 'apiKey') return;
  if (!requireCsrfForAdmin(r, reply)) return reply;
}

export async function requireReadHook(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  const r = req as WebRequest;
  await requireAuth(r, reply);
  if (reply.sent) return reply;
  if (r.webAuth?.kind === 'apiKey' && !hasReadScope(r.webAuth.scopes)) {
    reply.code(403).send({ error: 'forbidden' });
    return reply;
  }
}

/** Re-export for login refresh token generation. */
export { randomBytes };
