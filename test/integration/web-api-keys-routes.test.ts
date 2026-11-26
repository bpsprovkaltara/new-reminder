import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_READ = `nrk_keys_routes_r_${RUN}_000000000000000`;
const KEY_WRITE = `nrk_keys_routes_w_${RUN}_000000000000000`;
const ADMIN_EMAIL = `api-keys-routes-${RUN}@test.local`;
const CSRF = `csrf-api-keys-routes-${RUN}`;

const createdKeyIds: string[] = [];
let keyReadId: string;
let keyWriteId: string;
let adminId: string;

describe('/api/v1/api-keys routes (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const prisma = getPrisma();
    const hash = await bunPasswordHasher.hash(`Keys-Routes-${RUN}`);
    const admin = await prisma.adminUser.create({
      data: { email: ADMIN_EMAIL, passwordHash: hash },
    });
    adminId = admin.id;
    const r = await prisma.apiKey.create({
      data: { name: 'keys-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    const w = await prisma.apiKey.create({
      data: { name: 'keys-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    keyReadId = r.id;
    keyWriteId = w.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of createdKeyIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: id } });
      await prisma.apiKey.deleteMany({ where: { id } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.apiKey.deleteMany({ where: { id: { in: [keyReadId, keyWriteId] } } });
    await prisma.adminRefreshToken.deleteMany({ where: { adminUserId: adminId } });
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
    await prisma.adminUser.delete({ where: { id: adminId } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(adminId, ADMIN_EMAIL),
      [COOKIE_CSRF]: CSRF,
    };
  }

  test('GET /api-keys -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/api-keys' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /api-keys -> 403 with API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/api-keys', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('GET /api-keys -> 200 lists keys for admin session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/api-keys', cookies: adminCookies() });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().keys));
  });

  test('POST /api-keys -> 403 write API key (admin-only)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'blocked' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /api-keys -> 403 admin without CSRF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      payload: { name: 'no-csrf' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('POST /api-keys -> 400 name_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: {},
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'name_required');
  });

  test('POST /api-keys success returns raw key and api_key_create audit', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { name: `keys-route-${RUN}`, scopes: ['read'] },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { id: string; key: string };
    createdKeyIds.push(body.id);
    assert.match(body.key, /^nrk_/);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: body.id, action: 'api_key_create' },
    });
    assert.equal(audit?.actorAdminId, adminId);
  });

  test('POST /api-keys/:id/revoke -> 404 unknown id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/nonexistent-id/revoke',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('POST /api-keys/:id/revoke -> 403 read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${keyReadId}/revoke`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /api-keys/:id/revoke success and second revoke -> 404', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { name: `to-revoke-${RUN}` },
    });
    const id = (created.json() as { id: string }).id;
    createdKeyIds.push(id);
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${id}/revoke`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: id, action: 'api_key_revoke' },
    });
    assert.equal(audit?.actorAdminId, adminId);
    const again = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${id}/revoke`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(again.statusCode, 404);
  });
});