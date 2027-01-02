import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import * as db from '../../src/db/database';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_WRITE = `nrk_rem_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_rem_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = 'web-reminders-routes-admin';
const CSRF = 'csrf-reminders-routes';

const reminderIds: string[] = [];
const phones: string[] = [];
const deliveryIds: string[] = [];
let keyWriteId: string;
let keyReadId: string;

describe('/api/v1/reminders routes (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'reminders-routes@test' } });
    app = await buildWebApp();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'rem-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'rem-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of reminderIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: id } });
      await prisma.reminderParticipant.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.autoResendState.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const d of deliveryIds.splice(0)) await prisma.reminderDelivery.deleteMany({ where: { id: d } });
    for (const phone of phones.splice(0)) {
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.adminAuditLog.deleteMany({ where: { actorApiKeyId: keyWriteId } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function remId(suffix: string): string {
    const id = `wrr_${RUN}_${suffix}`;
    reminderIds.push(id);
    return id;
  }

  async function seedUser(): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Route Test User', 'user');
    return phone;
  }

  const baseBody = (id: string) => ({
    id,
    title: 'Route test',
    time: '08:00',
    days: [1, 2, 3],
    messageTemplate: 'hello {name}',
  });

  function adminWrite(method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: { [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'reminders-routes@test'), [COOKIE_CSRF]: CSRF },
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  async function createReminder(id: string, target: 'all_active' | 'custom' = 'all_active') {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(id), target },
    });
    assert.equal(res.statusCode, 200, res.body);
    return id;
  }

  test('GET /reminders -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/reminders' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /reminders -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/reminders', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().reminders));
  });

  test('POST /reminders -> 403 with read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_READ },
      payload: baseBody(remId('read403')),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /reminders -> 403 admin write without CSRF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      cookies: { [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'reminders-routes@test'), [COOKIE_CSRF]: CSRF },
      payload: baseBody(remId('nocsrf')),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('POST /reminders -> 400 missing_fields', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { id: remId('missing'), time: '08:00', days: [1], messageTemplate: 'x' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'missing_fields');
  });

  test('POST /reminders success all_active writes reminder_upsert audit', async () => {
    const id = remId('create_aa');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(id), target: 'all_active' },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_upsert' } });
    assert.ok(audit);
    assert.equal(audit?.actorApiKeyId, keyWriteId);
  });

  test('GET /reminders/:id -> 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/reminders/does-not-exist',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('GET /reminders/:id returns reminder and empty participants for all_active', async () => {
    const id = await createReminder(remId('get_one'), 'all_active');
    const res = await app.inject({ method: 'GET', url: `/api/v1/reminders/${id}`, headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { reminder: { target: string }; participants: string[] };
    assert.equal(body.reminder.target, 'all_active');
    assert.deepEqual(body.participants, []);
  });

  test('GET /reminders lists participantCount for custom targets', async () => {
    const id = await createReminder(remId('pcount'), 'custom');
    const phone = await seedUser();
    const add = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    assert.equal(add.statusCode, 200, add.body);
    const res = await app.inject({ method: 'GET', url: '/api/v1/reminders', headers: { 'x-api-key': KEY_READ } });
    const row = (res.json().reminders as Array<{ id: string; participantCount?: number }>).find((r) => r.id === id);
    assert.equal(row?.participantCount, 1);
  });

  test('PATCH /reminders/:id -> 404', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/reminders/missing-id',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { title: 'nope' },
    });
    assert.equal(res.statusCode, 404);
  });

  test('PATCH /reminders/:id success writes reminder_patch audit', async () => {
    const id = await createReminder(remId('patch'));
    const res = await adminWrite('PATCH', `/api/v1/reminders/${id}`, { title: 'Patched title' });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_patch' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
  });

  test('PATCH /reminders/:id/active -> 400 isActive_required', async () => {
    const id = await createReminder(remId('active400'));
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/reminders/${id}/active`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: {},
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'isActive_required');
  });

  test('PATCH /reminders/:id/active -> 404', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/reminders/no-such/active',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { isActive: false },
    });
    assert.equal(res.statusCode, 404);
  });

  test('PATCH /reminders/:id/active success writes reminder_active audit', async () => {
    const id = await createReminder(remId('active'));
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/reminders/${id}/active`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { isActive: false },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_active' } });
    assert.deepEqual(audit?.metadata, { isActive: false });
  });

  test('a path that ends in a space never reaches the reminder without it', async () => {
    const id = `space-${Date.now()}`;
    await getPrisma().reminderDefinition.create({ data: { id, title: 'x', time: '08:00', messageTemplate: 'm' } });
    try {
      for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
        const res = await app.inject({
          method,
          url: `/api/v1/reminders/${id}%20`,
          headers: { 'x-api-key': KEY_WRITE },
          ...(method === 'PATCH' && { payload: { title: 'salah' } }),
        });
        assert.equal(res.statusCode, 404, `${method} ${res.body}`);
      }
      const kept = await getPrisma().reminderDefinition.findUniqueOrThrow({ where: { id } });
      assert.equal(kept.title, 'x');
    } finally {
      await getPrisma().reminderDefinition.deleteMany({ where: { id } });
    }
  });

  test('PATCH /reminders/:id drops the date or day rule of the old schedule type', async () => {
    const id = `schedule-${Date.now()}`;
    await getPrisma().reminderDefinition.create({
      data: { id, title: 'x', time: '08:00', messageTemplate: 'm', scheduleType: 'once', onceDate: '2098-01-02' },
    });
    const patch = async (payload: object) => {
      const res = await app.inject({ method: 'PATCH', url: `/api/v1/reminders/${id}`, headers: { 'x-api-key': KEY_WRITE }, payload });
      assert.equal(res.statusCode, 200, res.body);
      return getPrisma().reminderDefinition.findUniqueOrThrow({ where: { id } });
    };
    try {
      assert.equal((await patch({ title: 'y' })).onceDate, '2098-01-02');
      const monthly = await patch({ scheduleType: 'monthly', monthlyDayRule: '15' });
      assert.deepEqual([monthly.onceDate, monthly.monthlyDayRule], [null, '15']);
      assert.equal((await patch({ scheduleType: 'weekly' })).monthlyDayRule, null);
    } finally {
      await getPrisma().adminAuditLog.deleteMany({ where: { targetId: id } });
      await getPrisma().reminderDefinition.deleteMany({ where: { id } });
    }
  });

  test('DELETE /reminders/:id hard-deletes when no deliveries', async () => {
    const id = await createReminder(remId('hard_del'));
    const res = await adminWrite('DELETE', `/api/v1/reminders/${id}`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().softDeleted, false);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_delete' } });
    assert.ok(audit);
    reminderIds.splice(reminderIds.indexOf(id), 1);
    assert.equal(await getPrisma().reminderDefinition.count({ where: { id } }), 0);
  });

  test('DELETE /reminders/:id soft-deletes when deliveries exist', async () => {
    const id = await createReminder(remId('soft_del'));
    const phone = await seedUser();
    await getPrisma().reminderDelivery.create({
      data: {
        phone,
        date: '2099-01-01',
        reminderId: id,
        kind: 'INITIAL',
        slotTime: '08:00',
        status: 'SENT',
      },
    });
    await getPrisma().autoResendState.create({
      data: {
        phone,
        date: '2099-01-01',
        reminderId: id,
        followupCount: 0,
        maxFollowups: 2,
        nextRunAt: '2099-01-01T08:15:00.000Z',
        name: 'Route Test User',
        reminderTitle: 'Route test',
      },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().softDeleted, true);
    assert.equal(res.json().deliveryCount, 1);
    const def = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.equal(def?.isActive, false);
    assert.ok(def?.deletedAt);
    assert.equal(await getPrisma().reminderDelivery.count({ where: { reminderId: id } }), 1);
    assert.equal(await getPrisma().autoResendState.count({ where: { reminderId: id } }), 0);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_soft_delete' } });
    assert.ok(audit);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(
      listed.json().reminders.some((row: { id: string }) => row.id === id),
      false,
    );
    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(getRes.statusCode, 404);
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { title: 'Should 404' },
    });
    assert.equal(patchRes.statusCode, 404);
    const partRes = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, {
      phones: [phone],
    });
    assert.equal(partRes.statusCode, 404);
    const toggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/reminders/${id}/active`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { isActive: true },
    });
    assert.equal(toggleRes.statusCode, 404);
  });

  test('POST /reminders re-creating a soft-deleted id keeps history but starts with no participants', async () => {
    const id = await createReminder(remId('revive'), 'custom');
    const phone = await seedUser();
    const added = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    assert.equal(added.statusCode, 200, added.body);
    const prisma = getPrisma();
    await prisma.reminderDelivery.create({
      data: { phone, date: '2099-01-02', reminderId: id, kind: 'INITIAL', slotTime: '08:00', status: 'SENT' },
    });
    await prisma.reminderDefinition.update({ where: { id }, data: { unansweredStreak: 3, autoPausedAt: new Date() } });
    const del = await app.inject({ method: 'DELETE', url: `/api/v1/reminders/${id}`, headers: { 'x-api-key': KEY_WRITE } });
    assert.equal(del.json().softDeleted, true);

    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(id), target: 'custom' },
    });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().revived, true);

    const def = await prisma.reminderDefinition.findUnique({ where: { id } });
    assert.equal(def?.deletedAt, null);
    assert.equal(def?.isActive, true);
    assert.equal(def?.unansweredStreak, 0);
    assert.equal(def?.autoPausedAt, null);
    assert.equal(await prisma.reminderParticipant.count({ where: { reminderId: id } }), 0);
    assert.equal(await prisma.reminderDelivery.count({ where: { reminderId: id } }), 1);
  });

  test('DELETE /reminders/:id can remove absen_pagi; history stays hidden from live reads', async () => {
    const prisma = getPrisma();
    const original = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_pagi' } });
    assert.ok(original);
    const phone = await seedUser();
    const delivery = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: '2099-02-01',
        reminderId: 'absen_pagi',
        kind: 'INITIAL',
        slotTime: '07:25',
        status: 'SENT',
      },
    });
    deliveryIds.push(delivery.id);
    try {
      const res = await adminWrite('DELETE', '/api/v1/reminders/absen_pagi');
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().softDeleted, true);
      const getRes = await app.inject({
        method: 'GET',
        url: '/api/v1/reminders/absen_pagi',
        headers: { 'x-api-key': KEY_READ },
      });
      assert.equal(getRes.statusCode, 404);
      const listed = await app.inject({
        method: 'GET',
        url: '/api/v1/reminders',
        headers: { 'x-api-key': KEY_READ },
      });
      assert.equal(
        listed.json().reminders.some((row: { id: string }) => row.id === 'absen_pagi'),
        false,
      );
    } finally {
      await prisma.reminderDefinition.update({
        where: { id: 'absen_pagi' },
        data: {
          deletedAt: null,
          isActive: original.isActive,
          time: original.time,
        },
      });
    }
  });

  test('DELETE /reminders/:id lets admin delete a personal reminder without WhatsApp notice', async () => {
    const phone = await seedUser();
    const id = remId('personal_del');
    await db.upsertReminderDefinition({
      id,
      scope: 'personal',
      ownerPhone: phone,
      title: 'Catatan pribadi uji',
      time: '10:00',
      days: JSON.stringify([1, 2, 3, 4, 5]),
      messageTemplate: 'ingat {name}',
      target: 'custom',
      maxFollowups: 0,
      isActive: true,
    });
    const deliveriesBefore = await getPrisma().reminderDelivery.count({ where: { phone } });
    const res = await adminWrite('DELETE', `/api/v1/reminders/${id}`);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().softDeleted, false);
    assert.equal(await getPrisma().reminderDefinition.count({ where: { id } }), 0);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: id, action: 'reminder_delete' },
    });
    assert.ok(audit);
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    assert.equal(await getPrisma().reminderDelivery.count({ where: { phone } }), deliveriesBefore);
    reminderIds.splice(reminderIds.indexOf(id), 1);
  });

  test('GET /reminders/:id/participants -> 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/reminders/nope/participants',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 404);
  });

  test('GET /reminders/:id/participants lists phones', async () => {
    const id = await createReminder(remId('plist'), 'custom');
    const phone = await seedUser();
    await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${id}/participants`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().phones, [phone]);
  });

  test('POST /reminders/:id/participants -> 400 phones_required', async () => {
    const id = await createReminder(remId('ph_req'));
    const res = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phones_required');
  });

  test('POST /reminders/:id/participants -> 400 unknown_user', async () => {
    const id = await createReminder(remId('ph_unk'));
    const res = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: ['6289900112233'] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
  });

  test('POST /reminders/:id/participants -> 404', async () => {
    const phone = await seedUser();
    const res = await adminWrite('POST', '/api/v1/reminders/missing/participants', { phones: [phone] });
    assert.equal(res.statusCode, 404);
  });

  test('POST /reminders/:id/participants success writes participants_add audit', async () => {
    const id = await createReminder(remId('ph_add'), 'custom');
    const phone = await seedUser();
    const res = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'participants_add' } });
    assert.equal((audit?.metadata as { count: number }).count, 1);
  });

  test('DELETE /reminders/:id/participants/:phone -> 404 when not enrolled', async () => {
    const id = await createReminder(remId('ph_del404'));
    const phone = await seedUser();
    const res = await adminWrite('DELETE', `/api/v1/reminders/${id}/participants/${phone}`);
    assert.equal(res.statusCode, 404);
  });

  test('DELETE /reminders/:id/participants/:phone success writes participants_remove audit', async () => {
    const id = await createReminder(remId('ph_del'), 'custom');
    const phone = await seedUser();
    await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    const res = await adminWrite('DELETE', `/api/v1/reminders/${id}/participants/${encodeURIComponent(phone)}`);
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'participants_remove' } });
    assert.equal((audit?.metadata as { phone: string }).phone, phone);
  });

  test('POST /reminders/:id/test -> 400 phone_required', async () => {
    const id = await createReminder(remId('test400'));
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${id}/test`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: {},
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_required');
  });

  test('POST /reminders/:id/test -> 400 unknown_user', async () => {
    const id = await createReminder(remId('test_unk'));
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${id}/test`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: '6289900998877' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
  });

  test('POST /reminders/:id/test -> 404', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders/missing/test',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone },
    });
    assert.equal(res.statusCode, 404);
  });

  test('POST /reminders success with custom target', async () => {
    const id = remId('custom_tgt');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(id), target: 'custom' },
    });
    assert.equal(res.statusCode, 200);
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.equal(row?.target, 'custom');
  });

  test.each(['apiKey', 'admin'] as const)('POST /reminders/:id/test attributes reminder_test to %s', async (actor) => {
    const id = await createReminder(remId('test_ok'));
    const phone = await seedUser();
    await userRepo.promoteUserToVerified(getPrisma(), phone);
    const url = `/api/v1/reminders/${id}/test`;
    const payload = { phone };
    const res = actor === 'admin'
      ? await adminWrite('POST', url, payload)
      : await app.inject({ method: 'POST', url, headers: { 'x-api-key': KEY_WRITE }, payload });
    assert.equal(res.statusCode, 200, res.body);
    const deliveryId = res.json().deliveryId as string;
    assert.ok(deliveryId);
    deliveryIds.push(deliveryId);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_test' } });
    assert.equal((audit?.metadata as { phone: string }).phone, phone);
    assert.equal(audit?.actorAdminId, actor === 'admin' ? ADMIN_ID : null);
    assert.equal(audit?.actorApiKeyId, actor === 'apiKey' ? keyWriteId : null);
  });

  test('an admin can create, deactivate, and delete a custom reminder with audit attribution', async () => {
    const id = remId('admin_custom');
    const url = `/api/v1/reminders/${id}`;
    const created = await adminWrite('POST', '/api/v1/reminders', { ...baseBody(id), target: 'custom' });
    assert.equal(created.statusCode, 200, created.body);
    const deactivated = await adminWrite('PATCH', `${url}/active`, { isActive: false });
    assert.equal(deactivated.statusCode, 200, deactivated.body);
    const deleted = await adminWrite('DELETE', url);
    assert.equal(deleted.statusCode, 200, deleted.body);

    const audit = await getPrisma().adminAuditLog.findMany({ where: { targetId: id } });
    assert.deepEqual(audit.map(({ action }) => action).sort(), [
      'reminder_active', 'reminder_delete', 'reminder_upsert',
    ]);
    assert.ok(audit.every(({ actorAdminId, actorApiKeyId }) => actorAdminId === ADMIN_ID && actorApiKeyId === null));
  });

  test('a write key can edit a custom reminder and manage its participants with audit attribution', async () => {
    const id = await createReminder(remId('key_custom'), 'custom');
    const phone = await seedUser();
    const url = `/api/v1/reminders/${id}`;
    const headers = { 'x-api-key': KEY_WRITE };
    const patched = await app.inject({ method: 'PATCH', url, headers, payload: { days: [4, 6] } });
    assert.equal(patched.statusCode, 200, patched.body);
    const added = await app.inject({ method: 'POST', url: `${url}/participants`, headers, payload: { phones: [phone] } });
    assert.equal(added.statusCode, 200, added.body);
    const removed = await app.inject({ method: 'DELETE', url: `${url}/participants/${encodeURIComponent(phone)}`, headers });
    assert.equal(removed.statusCode, 200, removed.body);

    const audit = await getPrisma().adminAuditLog.findMany({ where: { targetId: id, action: { not: 'reminder_upsert' } } });
    assert.deepEqual(audit.map(({ action }) => action).sort(), [
      'participants_add', 'participants_remove', 'reminder_patch',
    ]);
    assert.ok(audit.every(({ actorAdminId, actorApiKeyId }) => actorApiKeyId === keyWriteId && actorAdminId === null));
  });

  test('POST /reminders accepts days as a JSON string, isActive false, and maxFollowups', async () => {
    const id = remId('days_str');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(id), days: '[1,2,4]', isActive: false, maxFollowups: 5 },
    });
    assert.equal(res.statusCode, 200, res.body);
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.deepEqual(row?.days, [1, 2, 4]);
    assert.equal(row?.isActive, false);
    assert.equal(row?.maxFollowups, 5);
  });



  test('GET /reminders/:id returns participants for a custom target', async () => {
    const id = await createReminder(remId('get_custom'), 'custom');
    const phone = await seedUser();
    const add = await adminWrite('POST', `/api/v1/reminders/${id}/participants`, { phones: [phone] });
    assert.equal(add.statusCode, 200, add.body);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { reminder: { target: string }; participants: string[] };
    assert.equal(body.reminder.target, 'custom');
    assert.deepEqual(body.participants, [phone]);
    assert.equal(Object.hasOwn(body, 'team'), false);
    assert.equal(Object.hasOwn(body.reminder, 'teamId'), false);
  });

  test('GET /reminders/:id maps invalid days JSON to an empty array', async () => {
    const id = await createReminder(remId('bad_days'));
    await getPrisma().reminderDefinition.update({ where: { id }, data: { days: 'not-json' } });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().reminder.days, []);
  });

  test('PATCH /reminders/:id accepts days as a JSON string', async () => {
    const id = await createReminder(remId('patch_days'));
    const res = await adminWrite('PATCH', `/api/v1/reminders/${id}`, { days: '[5,6]' });
    assert.equal(res.statusCode, 200, res.body);
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.deepEqual(row?.days, [5, 6]);
  });


  test('DELETE /reminders/:id -> 404 when missing', async () => {
    const res = await adminWrite('DELETE', '/api/v1/reminders/no-such-reminder');
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /reminders/:id/participants/:phone -> 404 when reminder missing', async () => {
    const phone = await seedUser();
    const res = await adminWrite('DELETE', `/api/v1/reminders/missing/participants/${phone}`);
    assert.equal(res.statusCode, 404);
  });




});