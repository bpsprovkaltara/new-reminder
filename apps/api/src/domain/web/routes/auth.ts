import type { FastifyInstance } from 'fastify';

import { randomBytes, randomUUID } from 'node:crypto';
import { env } from '../../config/env';
import * as db from '../../db/database';
import {
  COOKIE_REFRESH,
  clearAuthCookies,
  hashToken,
  setAuthCookies,
  signAccess,
  type WebRequest,
  requireAuth,
} from '../auth';
import { meResponseSchema } from '../response-schemas';
import type { PasswordHasher } from '../../adapters/auth/port';

export async function registerAuthRoutes(app: FastifyInstance, passwordHasher: PasswordHasher): Promise<void> {
  // Kicked off once at registration (not awaited) so an unknown-email login
  // still pays the same password verify cost as a real one instead of
  // short-circuiting, which would otherwise leak via response timing which
  // emails are registered.
  const dummyPasswordHash: Promise<string> = passwordHasher.hash(randomBytes(32).toString('hex'));

  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: env.WEB_LOGIN_RATE_MAX,
          timeWindow: env.WEB_LOGIN_RATE_TIME_WINDOW_MS,
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { email?: string; password?: string };
      if (!body?.email || !body?.password) {
        reply.code(400).send({ error: 'email_password_required' });
        return;
      }
      const user = await db.findAdminUserByEmail(body.email);
      const hashToVerify = user ? user.passwordHash : await dummyPasswordHash;
      const ok = await passwordHasher.verify(body.password, hashToVerify);
      if (!user || !ok) {
        reply.code(401).send({ error: 'invalid_credentials' });
        return;
      }
      const refreshRaw = randomBytes(32).toString('hex');
      const refreshHash = hashToken(refreshRaw);
      const familyId = randomUUID();
      const tokenId = randomUUID();
      const exp = new Date(
        Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000,
      );
      await db.createAdminRefreshToken({
        id: tokenId,
        adminUserId: user.id,
        tokenHash: refreshHash,
        familyId,
        expiresAt: exp,
        userAgentHash: null,
        ipHash: null,
      });
      const csrf = randomBytes(16).toString('hex');
      const access = signAccess(user.id, user.email);
      setAuthCookies(reply, access, refreshRaw, csrf);
      await db.writeAdminAudit({
        actorAdminId: user.id,
        action: 'login',
        targetType: 'admin',
        targetId: user.id,
        metadata: {},
      });
      reply.send({ ok: true, email: user.email });
    },
  );

  app.post('/api/v1/auth/refresh', async (req, reply) => {
    const raw = req.cookies[COOKIE_REFRESH];
    if (!raw) {
      reply.code(401).send({ error: 'no_refresh' });
      return;
    }
    const h = hashToken(raw);
    const anyRow = await db.findAdminRefreshAnyByHash(h);
    if (!anyRow) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'invalid_refresh' });
      return;
    }
    if (anyRow.revokedAt) {
      await db.revokeAdminRefreshFamily(anyRow.familyId);
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'refresh_reuse' });
      return;
    }
    if (anyRow.expiresAt < new Date()) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'expired_refresh' });
      return;
    }
    const admin = await db.findAdminUserById(anyRow.adminUserId);
    if (!admin) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'invalid_admin' });
      return;
    }
    const refreshRaw = randomBytes(32).toString('hex');
    const refreshHash = hashToken(refreshRaw);
    const tokenId = randomUUID();
    const exp = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
    // Atomic: mark-rotated + create-new-token run in one Prisma transaction with a
    // conditional WHERE (revokedAt: null), so two parallel refreshes on the same
    // token can't both succeed — the loser's update affects 0 rows and rotate()
    // returns false instead of minting a second valid token for the same family.
    const rotated = await db.rotateAdminRefreshToken({
      oldTokenId: anyRow.id,
      newToken: {
        id: tokenId,
        adminUserId: admin.id,
        tokenHash: refreshHash,
        familyId: anyRow.familyId,
        expiresAt: exp,
        userAgentHash: null,
        ipHash: null,
      },
    });
    if (!rotated) {
      await db.revokeAdminRefreshFamily(anyRow.familyId);
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'refresh_reuse' });
      return;
    }
    const csrf = randomBytes(16).toString('hex');
    const access = signAccess(admin.id, admin.email);
    setAuthCookies(reply, access, refreshRaw, csrf);
    reply.send({ ok: true });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const raw = req.cookies[COOKIE_REFRESH];
    if (raw) {
      const row = await db.findAdminRefreshAnyByHash(hashToken(raw));
      if (row && !row.revokedAt) await db.revokeAdminRefreshById(row.id);
    }
    clearAuthCookies(reply);
    reply.send({ ok: true });
  });

  app.get('/api/v1/auth/me', { schema: { response: { 200: meResponseSchema } } }, async (req, reply) => {
    const r = req as WebRequest;
    await requireAuth(r, reply);
    if (reply.sent) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.send({ kind: 'apiKey', keyId: r.webAuth.keyId });
      return;
    }
    const admin = await db.findAdminUserById(r.webAuth!.adminId);
    reply.send({ kind: 'admin', id: admin?.id, email: admin?.email });
  });
}
