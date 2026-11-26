import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import * as notificationQueue from '../../src/queues/notification-queue';
import { env } from '../../src/config/env';

const RUN = Date.now();
const KEY_READ = `nrk_notif_routes_r_${RUN}_000000000000000`;
const KEY_WRITE = `nrk_notif_routes_w_${RUN}_000000000000000`;
const KEY_OTHER = `nrk_notif_routes_o_${RUN}_000000000000000`;
const ADMIN_EMAIL = `notif-routes-${RUN}@test.local`;
const CSRF = `csrf-notif-routes-${RUN}`;
const USER_PHONE = `62812${String(RUN).slice(-8)}`;

const createdNotificationIds: string[] = [];
let keyReadId: string;
let keyWriteId: string;
let keyOtherId: string;
let adminId: string;

describe('/api/v1/notifications routes (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const prisma = getPrisma();
    const hash = await bunPasswordHasher.hash(`Notif-Routes-${RUN}`);
    const admin = await prisma.adminUser.create({
      data: { email: ADMIN_EMAIL, passwordHash: hash },
    });
    adminId = admin.id;
    await prisma.user.upsert({
      where: { phone: USER_PHONE },
      create: { phone: USER_PHONE, name: 'Notif Route User', isActive: true, role: 'user' },
      update: { isActive: true },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'notif-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    const w = await prisma.apiKey.create({
      data: { name: 'notif-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['write'] },
    });
    const o = await prisma.apiKey.create({
      data: { name: 'notif-routes-other', keyPrefix: KEY_OTHER.slice(0, 12), keyHash: hashApiKey(KEY_OTHER), scopes: ['read', 'write'] },
    });
    keyReadId = r.id;
    keyWriteId = w.id;
    keyOtherId = o.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    if (createdNotificationIds.length) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: { in: createdNotificationIds } } });
      await prisma.notification.deleteMany({ where: { id: { in: createdNotificationIds.splice(0) } } });
    }
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.user.deleteMany({ where: { phone: USER_PHONE } });
    await prisma.apiKey.deleteMany({ where: { id: { in: [keyReadId, keyWriteId, keyOtherId] } } });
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

  test('POST -> 401 without credentials', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      payload: { phone: USER_PHONE, message: 'hi' },
    });
    assert.equal(res.statusCode, 401);
  });

  test('POST -> 400 phone_message_required when fields missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: ' ', message: '' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_message_required');
  });

  test('POST -> 400 message_too_long', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'x'.repeat(env.NOTIFY_MESSAGE_MAX_LENGTH + 1) },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'message_too_long');
  });

  test('POST -> 400 invalid_phone', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: 'not-a-phone', message: 'hi' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'invalid_phone');
  });

  test('POST -> 400 unknown_user', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: '6281999999999', message: 'hi' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
  });

  test('POST -> 201 queues notification and writes audit', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'route-create' },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { ok: boolean; notification: { id: string; status: string } };
    assert.equal(body.ok, true);
    assert.equal(body.notification.status, 'QUEUED');
    createdNotificationIds.push(body.notification.id);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { action: 'notification_create', targetId: body.notification.id },
    });
    assert.ok(audit);
  });

  test('POST idempotency returns existing row for the same API key', async () => {
    const key = `idem-${RUN}`;
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'idem', idempotencyKey: key },
    });
    const firstBody = first.json() as { notification: { id: string }; deduplicated?: boolean };
    createdNotificationIds.push(firstBody.notification.id);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'idem', idempotencyKey: key },
    });
    const secondBody = second.json() as { notification: { id: string }; deduplicated?: boolean };
    assert.equal(secondBody.deduplicated, true);
    assert.equal(secondBody.notification.id, firstBody.notification.id);
  });

  test('POST enqueue failure marks row failed and returns 503', async () => {
    const spy = vi.spyOn(notificationQueue, 'enqueueNotification').mockRejectedValueOnce(new Error('redis down'));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'enqueue-fail' },
    });
  assert.equal(res.statusCode, 503, res.body);
    const body = res.json() as { error: string; id: string };
    assert.equal(body.error, 'enqueue_failed');
    createdNotificationIds.push(body.id);
    const row = await getPrisma().notification.findUnique({ where: { id: body.id } });
    assert.equal(row?.status, 'FAILED');
    assert.ok(row?.lastError?.includes('redis'));
    spy.mockRestore();
  });

  test('GET by id -> 404 for other API key owner', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'scoped' },
    });
    const id = (create.json() as { notification: { id: string } }).notification.id;
    createdNotificationIds.push(id);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${id}`,
      headers: { 'x-api-key': KEY_OTHER },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('GET by id -> 200 for creator key', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'read-one' },
    });
    const id = (create.json() as { notification: { id: string } }).notification.id;
    createdNotificationIds.push(id);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().notification.id, id);
  });

  test('GET list scopes to API key and supports status filter', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: USER_PHONE, message: 'list-me' },
    });
    const id = (create.json() as { notification: { id: string } }).notification.id;
    createdNotificationIds.push(id);
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications?phone=${USER_PHONE}&status=QUEUED&take=10`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(list.statusCode, 200);
    const body = list.json() as { items: Array<{ id: string }> };
    assert.ok(body.items.some((row) => row.id === id));
    const otherList = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_OTHER },
    });
    const otherBody = otherList.json() as { items: Array<{ id: string }> };
    assert.equal(otherBody.items.some((row) => row.id === id), false);
  });

  test('POST -> 403 with read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': KEY_READ },
      payload: { phone: USER_PHONE, message: 'read-only blocked' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('admin session can list all notifications', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications?take=5',
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().items));
  });
});