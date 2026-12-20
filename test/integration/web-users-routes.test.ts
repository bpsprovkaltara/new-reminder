import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_WRITE = `nrk_users_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_users_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = `web-users-routes-admin-${RUN}`;
const CSRF = `csrf-users-routes-${RUN}`;

const phones: string[] = [];
let keyWriteId: string;
let keyReadId: string;

describe('/api/v1/users routes (integration, excludes role-only web-users-role.test)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'users-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'users-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.adminAuditLog.deleteMany({ where: { actorApiKeyId: keyWriteId } });
  });

  afterAll(async () => {
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function seedUser(name = 'Users Route', role: 'user' | 'admin' = 'user'): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, name, role);
    return phone;
  }

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, `users-routes-${RUN}@test.local`),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminWrite(method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('GET /users -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/users' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /users -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/users', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().users));
  });

  test('POST /users -> 403 read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_READ },
      payload: { phone: uniquePhone(), name: 'X' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /users -> 400 phone_name_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: uniquePhone() },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_name_required');
  });

  test('POST /users via API key upserts user and user_upsert audit', async () => {
    const phone = uniquePhone();
    phones.push(phone);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone, name: 'Baru' },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_upsert' },
    });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
  });

  test('POST /users admin -> 403 without CSRF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      cookies: adminCookies(),
      payload: { phone: uniquePhone(), name: 'Admin No CSRF' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('PATCH /users/:phone -> 404', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${uniquePhone()}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'Nope' },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('PATCH /users/:phone -> 400 validation_error for bad time', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { reminderPagi: '25:99' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'validation_error');
  });

  test('PATCH /users/:phone success user_patch audit', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'Diubah', isActive: false },
    });
    assert.equal(res.statusCode, 200, res.body);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_patch' },
    });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.isActive, false);
  });

  test('DELETE /users/:phone -> 404', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${uniquePhone()}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /users/:phone success user_delete audit', async () => {
    const phone = await seedUser();
    const res = await adminWrite('DELETE', `/api/v1/users/${encodeURIComponent(phone)}`);
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_delete' },
    });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    phones.splice(phones.indexOf(phone), 1);
    assert.equal(await getPrisma().user.count({ where: { phone } }), 0);
  });

  test('POST /users/bulk -> 400 csv_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: '   ' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'csv_required');
  });

  function bulkPhone(seq: number): string {
    return `62899${String(RUN).slice(-5)}${String(seq).padStart(3, '0')}`;
  }

  test('GET /users clamps take and skip query params', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/users?take=999&skip=-3&q=',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().users));
    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/users?take=abc&skip=xyz',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(bad.statusCode, 200);
  });

  test('POST /users with role via API key -> 403', async () => {
    const phone = uniquePhone();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone, name: 'Role Key', role: 'admin' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
    assert.equal(await getPrisma().user.count({ where: { phone } }), 0);
  });

  test('POST /users admin can set role', async () => {
    const phone = uniquePhone();
    phones.push(phone);
    const res = await adminWrite('POST', '/api/v1/users', { phone, name: 'Admin Role', role: 'admin' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.role, 'admin');
  });

  test('PATCH /users/:phone role via API key -> 403', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { role: 'admin' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('PATCH /users/:phone writes pagi, sore, hariKerja string, and maxFollowups', async () => {
    const phone = await seedUser();
    const res = await adminWrite('PATCH', `/api/v1/users/${phone}`, {
      reminderPagi: '07:10',
      reminderSore: '16:40',
      hariKerja: '[1,2,3,4,5]',
      maxFollowups: 4,
    });
    assert.equal(res.statusCode, 200, res.body);
    const row = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(row?.reminderPagi, '07:10');
    assert.equal(row?.reminderSore, '16:40');
    assert.deepEqual(row?.hariKerja, [1, 2, 3, 4, 5]);
    assert.equal(row?.maxFollowups, 4);
  });

  test('POST /users/bulk -> 413 csv_too_large', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: 'x'.repeat(65537) },
    });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error, 'csv_too_large');
  });

  test('POST /users/bulk success user_bulk_upsert audit', async () => {
    const p1 = bulkPhone(1);
    const p2 = bulkPhone(2);
    phones.push(p1, p2);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: `phone,name\n${p1},Satu\n${p2},Dua` },
    });
    assert.equal(res.statusCode, 200);
    const summary = res.json().summary as { inserted: number; updated: number; unique: number };
    assert.ok(summary.inserted + summary.updated >= 2);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { action: 'user_bulk_upsert', actorApiKeyId: keyWriteId },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(audit);
    const meta = audit!.metadata as { unique?: number };
    assert.equal(meta.unique, 2);
  });

  describe('POST /users/bulk-action', () => {
    test('activate and deactivate succeed and write one user_patch audit per affected user', async () => {
      const inactive = await seedUser('Bulk Inactive');
      await getPrisma().user.update({
        where: { phone: inactive },
        data: { isActive: false },
      });
      const active = await seedUser('Bulk Active');

      const activateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [inactive],
      });
      assert.equal(activateRes.statusCode, 200, activateRes.body);
      assert.deepEqual(activateRes.json(), { succeeded: [inactive], skipped: [] });
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: inactive } }))?.isActive,
        true,
      );

      const deactivateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'deactivate',
        phones: [active],
      });
      assert.equal(deactivateRes.statusCode, 200, deactivateRes.body);
      assert.deepEqual(deactivateRes.json(), { succeeded: [active], skipped: [] });
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: active } }))?.isActive,
        false,
      );

      const audits = await getPrisma().adminAuditLog.findMany({
        where: {
          action: 'user_patch',
          actorAdminId: ADMIN_ID,
          targetId: { in: [inactive, active] },
        },
      });
      assert.equal(audits.length, 2);
      for (const row of audits) {
        assert.deepEqual(row.metadata, { bulk: true, action: row.targetId === inactive ? 'activate' : 'deactivate' });
      }
    });

    test('skips not_found, admin, and already_in_state without audit', async () => {
      const missing = uniquePhone();
      const adminPhone = await seedUser('Bulk Admin', 'admin');
      const alreadyActive = await seedUser('Bulk Already Active');
      const alreadyInactive = await seedUser('Bulk Already Inactive');
      await getPrisma().user.update({
        where: { phone: alreadyInactive },
        data: { isActive: false },
      });

      const deactivateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'deactivate',
        phones: [missing, adminPhone, alreadyInactive],
      });
      assert.equal(deactivateRes.statusCode, 200, deactivateRes.body);
      assert.deepEqual(deactivateRes.json(), {
        succeeded: [],
        skipped: [
          { phone: missing, reason: 'not_found' },
          { phone: adminPhone, reason: 'admin' },
          { phone: alreadyInactive, reason: 'already_in_state' },
        ],
      });

      const activateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [alreadyActive],
      });
      assert.equal(activateRes.statusCode, 200, activateRes.body);
      assert.deepEqual(activateRes.json().skipped, [
        { phone: alreadyActive, reason: 'already_in_state' },
      ]);

      const bulkAudits = await getPrisma().adminAuditLog.findMany({
        where: {
          actorAdminId: ADMIN_ID,
          action: 'user_patch',
          targetId: { in: [missing, adminPhone, alreadyInactive, alreadyActive] },
        },
      });
      assert.equal(bulkAudits.length, 0);
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: adminPhone } }))?.isActive,
        true,
      );
    });

    test('schema rejects empty list, more than 100 phones, and unknown action', async () => {
      const empty = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [],
      });
      assert.equal(empty.statusCode, 400);
      assert.equal(empty.json().error, 'validation_error');

      const tooMany = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: Array.from({ length: 101 }, (_, i) => uniquePhone() + String(i)),
      });
      assert.equal(tooMany.statusCode, 400);
      assert.equal(tooMany.json().error, 'validation_error');

      const unknown = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'invite',
        phones: [uniquePhone()],
      });
      assert.equal(unknown.statusCode, 400);
      assert.equal(unknown.json().error, 'validation_error');
    });

    test('API key gets 403', async () => {
      const phone = await seedUser();
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/users/bulk-action',
        headers: { 'x-api-key': KEY_WRITE },
        payload: { action: 'activate', phones: [phone] },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().error, 'forbidden');
    });

    test('admin cookie session requires CSRF', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/users/bulk-action',
        cookies: adminCookies(),
        payload: { action: 'activate', phones: [uniquePhone()] },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().error, 'csrf_required');
    });
  });
});