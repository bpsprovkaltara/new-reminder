import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_WRITE = `nrk_leave_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_leave_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = 'web-leaves-routes-admin';
const CSRF = 'csrf-leaves-routes';

const leaveIds: bigint[] = [];
const phones: string[] = [];
let keyWriteId: string;
let keyReadId: string;

describe('/api/v1/leaves routes (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'leaves-routes@test' } });
    app = await buildWebApp();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'leave-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'leave-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of leaveIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: String(id) } });
      await prisma.leaveRequest.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function seedUser(): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Leave Test User', 'user');
    return phone;
  }

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'leaves-routes@test'),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminWrite(url: string, payload?: unknown) {
    return app.inject({
      method: 'POST',
      url,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('GET /leaves -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/leaves' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /leaves -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/leaves', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().leaves));
  });

  test('GET /leaves?phone= filters by user', async () => {
    const phone = await seedUser();
    const created = await getPrisma().leaveRequest.create({
      data: { phone, startDate: '2098-03-01', endDate: '2098-03-05', reason: 'Filter test', status: 'approved' },
    });
    leaveIds.push(created.id);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/leaves?phone=${encodeURIComponent(phone)}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    const leaves = res.json().leaves as Array<{ phone: string }>;
    assert.ok(leaves.every((l) => l.phone === phone));
  });

  test('POST /leaves -> 403 with write API key (admin-only)', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/leaves',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone, startDate: '2098-04-01', endDate: '2098-04-02', reason: 'x' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /leaves -> 403 read-only API key on write hook', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/leaves',
      headers: { 'x-api-key': KEY_READ },
      payload: { phone, startDate: '2098-04-03', endDate: '2098-04-04' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /leaves -> 403 admin without CSRF', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/leaves',
      cookies: adminCookies(),
      payload: { phone, startDate: '2098-04-05', endDate: '2098-04-06', reason: 'cuti' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('POST /leaves -> 400 phone_start_end_required', async () => {
    const res = await adminWrite('/api/v1/leaves', { phone: '6289900112233' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_start_end_required');
  });

  test('POST /leaves -> 400 unknown_user', async () => {
    const res = await adminWrite('/api/v1/leaves', {
      phone: '6289900112244',
      startDate: '2098-05-01',
      endDate: '2098-05-02',
      reason: 'cuti',
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
  });

  test('POST /leaves success writes leave_create audit', async () => {
    const phone = await seedUser();
    const res = await adminWrite('/api/v1/leaves', {
      phone,
      startDate: '2098-06-01',
      endDate: '2098-06-03',
      reason: 'Liburan',
    });
    assert.equal(res.statusCode, 200, res.body);
    const id = BigInt(res.json().id as number);
    leaveIds.push(id);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: String(id), action: 'leave_create' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    assert.equal((audit?.metadata as { phone: string }).phone, phone);
  });

  test('POST /leaves -> 409 overlap conflict', async () => {
    const phone = await seedUser();
    const first = await adminWrite('/api/v1/leaves', {
      phone,
      startDate: '2098-07-10',
      endDate: '2098-07-15',
      reason: 'first',
    });
    assert.equal(first.statusCode, 200, first.body);
    leaveIds.push(BigInt(first.json().id as number));
    const second = await adminWrite('/api/v1/leaves', {
      phone,
      startDate: '2098-07-12',
      endDate: '2098-07-20',
      reason: 'overlap',
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, 'overlap');
    assert.ok(second.json().leave);
  });

  test('POST /leaves/:id/cancel -> 403 with API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/leaves/1/cancel',
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /leaves/:id/cancel -> 400 invalid_id', async () => {
    const res = await adminWrite('/api/v1/leaves/not-a-number/cancel');
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'invalid_id');
  });

  test('POST /leaves/:id/cancel -> 404', async () => {
    const res = await adminWrite('/api/v1/leaves/999999999/cancel');
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('POST /leaves/:id/cancel success writes leave_cancel audit', async () => {
    const phone = await seedUser();
    const created = await getPrisma().leaveRequest.create({
      data: { phone, startDate: '2098-08-01', endDate: '2098-08-05', reason: 'cancel me', status: 'approved' },
    });
    leaveIds.push(created.id);
    const res = await adminWrite(`/api/v1/leaves/${created.id}/cancel`);
    assert.equal(res.statusCode, 200);
    const row = await getPrisma().leaveRequest.findUnique({ where: { id: created.id } });
    assert.equal(row?.status, 'cancelled');
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: String(created.id), action: 'leave_cancel' },
    });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
  });

  test('POST /leaves sets source=admin, rejects endDate < startDate, stops active Follow-ups, and GET returns source', async () => {
    const phone = await seedUser();
    const invalidRange = await adminWrite('/api/v1/leaves', {
      phone,
      startDate: '2098-09-10',
      endDate: '2098-09-05',
      reason: 'bad range',
    });
    assert.equal(invalidRange.statusCode, 400);
    assert.equal(invalidRange.json().error, 'invalid_date_range');

    await getPrisma().autoResendState.create({
      data: {
        phone,
        date: '2098-09-12',
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: '2098-09-12T08:00:00.000Z',
        name: 'Leave Test User',
        reminderTitle: 'Absen Pagi',
      },
    });

    const created = await adminWrite('/api/v1/leaves', {
      phone,
      startDate: '2098-09-10',
      endDate: '2098-09-15',
      reason: 'Admin mute',
    });
    assert.equal(created.statusCode, 200, created.body);
    leaveIds.push(BigInt(created.json().id as number));

    assert.equal(await getPrisma().autoResendState.count({ where: { phone } }), 0);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/leaves?phone=${encodeURIComponent(phone)}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(listRes.statusCode, 200);
    const leaves = listRes.json().leaves as Array<{ id: number; source: string }>;
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0]!.source, 'admin');
  });
});