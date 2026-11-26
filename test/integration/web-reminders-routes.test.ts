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
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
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
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/reminders/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().softDeleted, true);
    const def = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.equal(def?.isActive, false);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_soft_delete' } });
    assert.ok(audit);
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

  test('POST /reminders/:id/test -> 200 dispatches and writes reminder_test audit', async () => {
    const id = await createReminder(remId('test_ok'));
    const phone = await seedUser();
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${id}/test`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone },
    });
    assert.equal(res.statusCode, 200, res.body);
    const deliveryId = res.json().deliveryId as string;
    assert.ok(deliveryId);
    deliveryIds.push(deliveryId);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'reminder_test' } });
    assert.equal((audit?.metadata as { phone: string }).phone, phone);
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

  test('POST /reminders target team without teamId -> 400 team_id_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(remId('team_req')), target: 'team' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'team_id_required');
  });

  test('POST /reminders target team with unknown teamId -> 400 unknown_team', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { ...baseBody(remId('team_unk')), target: 'team', teamId: 'no-such-team' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_team');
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
    const body = res.json() as { reminder: { target: string }; participants: string[]; team: unknown };
    assert.equal(body.reminder.target, 'custom');
    assert.deepEqual(body.participants, [phone]);
    assert.equal(body.team, null);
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

  test('PATCH /reminders/:id target team without teamId -> 400 team_id_required', async () => {
    const id = await createReminder(remId('patch_team'));
    const res = await adminWrite('PATCH', `/api/v1/reminders/${id}`, { target: 'team' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'team_id_required');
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

  test('POST /reminders target team with known teamId succeeds', async () => {
    const teamId = `wrt${String(RUN).slice(-8)}tok`;
    await getPrisma().team.create({ data: { id: teamId, name: 'Tim Reminder' } });
    const id = remId('team_ok');
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/reminders',
        headers: { 'x-api-key': KEY_WRITE },
        payload: { ...baseBody(id), target: 'team', teamId },
      });
      assert.equal(res.statusCode, 200, res.body);
      const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
      assert.equal(row?.target, 'team');
      assert.equal(row?.teamId, teamId);
    } finally {
      await getPrisma().reminderDefinition.deleteMany({ where: { id } });
      reminderIds.splice(reminderIds.indexOf(id), 1);
      await getPrisma().team.deleteMany({ where: { id: teamId } });
    }
  });

  test('GET /reminders/:id returns team object for a team target', async () => {
    const teamId = `wrt${String(RUN).slice(-8)}tget`;
    await getPrisma().team.create({ data: { id: teamId, name: 'Tim Get' } });
    const id = remId('team_get');
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/reminders',
        headers: { 'x-api-key': KEY_WRITE },
        payload: { ...baseBody(id), target: 'team', teamId },
      });
      assert.equal(created.statusCode, 200, created.body);
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/reminders/${id}`,
        headers: { 'x-api-key': KEY_READ },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { reminder: { target: string; teamId: string }; participants: string[]; team: { id: string; name: string } | null };
      assert.equal(body.reminder.target, 'team');
      assert.equal(body.reminder.teamId, teamId);
      assert.deepEqual(body.participants, []);
      assert.ok(body.team && typeof body.team === 'object');
    } finally {
      await getPrisma().reminderDefinition.deleteMany({ where: { id } });
      reminderIds.splice(reminderIds.indexOf(id), 1);
      await getPrisma().team.deleteMany({ where: { id: teamId } });
    }
  });

  test('PATCH /reminders/:id target team with unknown teamId -> 400 unknown_team', async () => {
    const id = await createReminder(remId('patch_unk'));
    const res = await adminWrite('PATCH', `/api/v1/reminders/${id}`, { target: 'team', teamId: 'no-such-team' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_team');
  });

  test('PATCH /reminders/:id target team with known teamId succeeds', async () => {
    const teamId = `wrt${String(RUN).slice(-8)}tpat`;
    await getPrisma().team.create({ data: { id: teamId, name: 'Tim Patch' } });
    const id = await createReminder(remId('patch_team_ok'));
    try {
      const res = await adminWrite('PATCH', `/api/v1/reminders/${id}`, { target: 'team', teamId });
      assert.equal(res.statusCode, 200, res.body);
      const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
      assert.equal(row?.target, 'team');
      assert.equal(row?.teamId, teamId);
    } finally {
      await getPrisma().reminderDefinition.deleteMany({ where: { id } });
      reminderIds.splice(reminderIds.indexOf(id), 1);
      await getPrisma().team.deleteMany({ where: { id: teamId } });
    }
  });
});