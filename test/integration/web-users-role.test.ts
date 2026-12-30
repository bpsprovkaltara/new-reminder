import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const KEY_RAW = `nrk_users_role_${Date.now()}_000000000000000`;
const CSRF = 'csrf-users-role-test';
const phones: string[] = [];

describe('PATCH /users/:phone: role hanya untuk sesi admin', () => {
  let app: WebApp;
  let keyId: string;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: 'users-role-admin', email: 'admin@example.test' } });
    app = await buildWebApp();
    const key = await getPrisma().apiKey.create({
      data: { name: 'users-role-test', keyPrefix: KEY_RAW.slice(0, 12), keyHash: hashApiKey(KEY_RAW), scopes: ['read', 'write'] },
    });
    keyId = key.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: 'users-role-admin' } });
    await getPrisma().apiKey.deleteMany({ where: { id: keyId } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function seedUser(): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Role Test', 'user');
    return phone;
  }

  function patchWithKey(phone: string, payload: Record<string, unknown>) {
    return app.inject({ method: 'PATCH', url: `/api/v1/users/${phone}`, headers: { 'x-api-key': KEY_RAW }, payload });
  }

  test('API key tidak bisa menjadikan user admin (403, role tetap)', async () => {
    const phone = await seedUser();
    const res = await patchWithKey(phone, { role: 'admin' });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.role, 'user');
  });

  test('API key tetap boleh mengubah nama', async () => {
    const phone = await seedUser();
    const res = await patchWithKey(phone, { name: 'Nama Baru' });
    assert.equal(res.statusCode, 200, res.body);
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.name, 'Nama Baru');
  });

  test('sesi admin boleh mengubah role', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      cookies: { [COOKIE_ACCESS]: signAccess('users-role-admin', 'admin@example.test'), [COOKIE_CSRF]: CSRF },
      headers: { 'x-csrf-token': CSRF },
      payload: { role: 'admin' },
    });
    assert.equal(res.statusCode, 200, res.body);
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.role, 'admin');
  });

  test('bulk upsert lewat API key tidak menurunkan admin', async () => {
    const phone = `62899${String(Date.now()).slice(-6)}`;
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Admin Lama', 'admin');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_RAW },
      payload: { csv: `phone,name\n${phone},Admin Baru` },
    });
    assert.equal(res.statusCode, 200, res.body);
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.name, 'Admin Baru');
    assert.equal(user?.role, 'admin');
  });
});
