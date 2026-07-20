import type { FastifyInstance } from 'fastify';

import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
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


export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/v1/auth/login',
    { config: { rateLimit: { max: env.WEB_LOGIN_RATE_MAX, timeWindow: env.WEB_LOGIN_RATE_TIME_WINDOW_MS } } },
    async (req, reply) => {
      const body = req.body as { email?: string; password?: string };
      if (!body?.email || !body?.password) {
        reply.code(400).send({ error: 'email_password_required' });
        return;
      }
      const user = await db.findAdminUserByEmail(body.email);
      if (!user) {
        reply.code(401).send({ error: 'invalid_credentials' });
        return;
      }
      const ok = await argon2.verify(user.passwordHash, body.password);
      if (!ok) {
        reply.code(401).send({ error: 'invalid_credentials' });
        return;
      }
      const refreshRaw = randomBytes(32).toString('hex');
      const refreshHash = hashToken(refreshRaw);
      const familyId = randomUUID();
      const tokenId = randomUUID();
      const exp = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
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
    await db.markAdminRefreshRotated(anyRow.id);
    const refreshRaw = randomBytes(32).toString('hex');
    const refreshHash = hashToken(refreshRaw);
    const tokenId = randomUUID();
    const exp = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
    await db.createAdminRefreshToken({
      id: tokenId,
      adminUserId: admin.id,
      tokenHash: refreshHash,
      familyId: anyRow.familyId,
      expiresAt: exp,
      userAgentHash: null,
      ipHash: null,
    });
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

  app.get('/api/v1/auth/me', async (req, reply) => {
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
