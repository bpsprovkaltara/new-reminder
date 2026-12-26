import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import {
  COOKIE_ACCESS,
  COOKIE_REFRESH,
  COOKIE_CSRF,
  hashToken,
} from '../../src/web/auth';
import { hashApiKey } from '../../src/repositories/api-key.repository';

const RUN = Date.now();
const ADMIN_EMAIL = `web-auth-routes-${RUN}@test.local`;
const ADMIN_PASSWORD = `Test-Auth-Routes-${RUN}`;
const KEY_READ = `nrk_auth_routes_r_${RUN}_000000000000000`;

let app: FastifyInstance;
let adminId: string;
let keyReadId: string;

function parseSetCookies(res: { headers: Record<string, unknown> }): Record<string, string> {
  const raw = res.headers['set-cookie'];
  const lines = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  const out: Record<string, string> = {};
  for (const line of lines) {
    const part = String(line).split(';')[0]!;
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1);
  }
  return out;
}

function mergeCookies(...maps: Record<string, string>[]): Record<string, string> {
  return Object.assign({}, ...maps);
}

describe('/api/v1/auth routes (integration, beyond the guards in http-contract-access.test)', () => {
  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const hash = await bunPasswordHasher.hash(ADMIN_PASSWORD);
    const admin = await getPrisma().adminUser.create({
      data: { email: ADMIN_EMAIL, passwordHash: hash },
    });
    adminId = admin.id;
    const k = await getPrisma().apiKey.create({
      data: {
        name: 'auth-routes-read',
        keyPrefix: KEY_READ.slice(0, 12),
        keyHash: hashApiKey(KEY_READ),
        scopes: ['read'],
      },
    });
    keyReadId = k.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
    await prisma.adminRefreshToken.deleteMany({ where: { adminUserId: adminId } });
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.adminRefreshToken.deleteMany({ where: { adminUserId: adminId } });
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
    await prisma.adminUser.delete({ where: { id: adminId } });
    await prisma.apiKey.deleteMany({ where: { id: keyReadId } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function login(): Promise<Record<string, string>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    assert.equal(res.statusCode, 200, res.body);
    return parseSetCookies(res);
  }

  test('POST /auth/login -> 400 email_password_required', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: ADMIN_EMAIL } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'email_password_required');
  });

  test('POST /auth/login -> 401 invalid_credentials', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: ADMIN_EMAIL, password: 'wrong-password-xyz' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'invalid_credentials');
  });

  test('POST /auth/login success sets cookies and login audit', async () => {
    const cookies = await login();
    assert.ok(cookies[COOKIE_ACCESS]);
    assert.ok(cookies[COOKIE_REFRESH]);
    assert.ok(cookies[COOKIE_CSRF]);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { actorAdminId: adminId, action: 'login' },
    });
    assert.ok(audit);
  });

  test('POST /auth/refresh -> 401 no_refresh without cookie', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'no_refresh');
  });

  test('POST /auth/refresh -> 401 invalid_refresh', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { [COOKIE_REFRESH]: 'not-a-valid-refresh-token' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'invalid_refresh');
  });

  test('POST /auth/refresh rotates refresh token', async () => {
    const first = await login();
    const oldRefresh = first[COOKIE_REFRESH]!;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { [COOKIE_REFRESH]: oldRefresh, [COOKIE_ACCESS]: first[COOKIE_ACCESS]! },
    });
    assert.equal(res.statusCode, 200);
    const next = parseSetCookies(res);
    assert.ok(next[COOKIE_REFRESH]);
    assert.notEqual(next[COOKIE_REFRESH], oldRefresh);
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { [COOKIE_REFRESH]: oldRefresh },
    });
    assert.equal(reuse.statusCode, 401);
    assert.equal(reuse.json().error, 'refresh_reuse');
  });

  test('POST /auth/refresh -> 401 expired_refresh', async () => {
    const cookies = await login();
    const raw = cookies[COOKIE_REFRESH]!;
    await getPrisma().adminRefreshToken.updateMany({
      where: { tokenHash: hashToken(raw) },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { [COOKIE_REFRESH]: raw },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'expired_refresh');
  });

  test('POST /auth/logout revokes refresh', async () => {
    const cookies = await login();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies,
    });
    assert.equal(res.statusCode, 200);
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      cookies: { [COOKIE_REFRESH]: cookies[COOKIE_REFRESH]! },
    });
    assert.equal(again.statusCode, 401);
    assert.equal(again.json().error, 'refresh_reuse');
  });

  test('GET /auth/me -> 200 admin after login', async () => {
    const cookies = await login();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: mergeCookies(cookies, { [COOKIE_ACCESS]: cookies[COOKIE_ACCESS]! }),
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { kind: string; email?: string };
    assert.equal(body.kind, 'admin');
    assert.equal(body.email, ADMIN_EMAIL);
  });

  test('GET /auth/me -> 200 apiKey kind', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { kind: string; keyId?: string };
    assert.equal(body.kind, 'apiKey');
    assert.equal(body.keyId, keyReadId);
  });

  test('POST /auth/login -> 429 rate_limited (isolated client IP)', async () => {
    const rateIp = `203.0.113.${RUN % 200}`;
    const opts = {
      method: 'POST' as const,
      url: '/api/v1/auth/login',
      headers: { 'x-forwarded-for': rateIp },
      payload: { email: 'nobody@example.com', password: 'x' },
    };
    const max = 20;
    for (let i = 0; i < max; i++) {
      const r = await app.inject(opts);
      if (r.statusCode === 429) {
        assert.equal(r.json().error, 'rate_limited');
        return;
      }
    }
    const res = await app.inject(opts);
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().error, 'rate_limited');
  });
});