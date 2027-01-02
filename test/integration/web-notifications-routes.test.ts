import { describe, test, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import * as notifications from '../../src/db/database';
import * as notificationQueue from '../../src/queues/notification-queue';
import { encryptWebhookSecret } from '../../src/services/webhook-secret-crypto';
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
  let app: WebApp;

  beforeAll(async () => {
    app = await buildWebApp();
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

  test('a retry with the same idempotency key after an enqueue failure queues the message', async () => {
    const spy = vi.spyOn(notificationQueue, 'enqueueNotification').mockRejectedValueOnce(new Error('redis down'));
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/notifications',
        headers: { 'x-api-key': KEY_WRITE },
        payload: { phone: USER_PHONE, message: 'enqueue-retry', idempotencyKey: `retry-${RUN}` },
      });
    const failed = (await send()).json() as { error: string; id: string };
    assert.equal(failed.error, 'enqueue_failed');
    const retried = (await send()).json() as { notification: { id: string; status: string }; deduplicated?: boolean };
    createdNotificationIds.push(failed.id, retried.notification.id);
    assert.equal(retried.notification.status, 'QUEUED');
    assert.equal(retried.deduplicated, undefined);
    assert.notEqual(retried.notification.id, failed.id);
    assert.equal(spy.mock.calls.length, 2);
    // Once queued, the key is taken again.
    assert.equal((await send()).json().notification.id, retried.notification.id);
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

  const post = (url: string, payload: object, key = KEY_WRITE) =>
    app.inject({ method: 'POST', url: `/api/v1/notifications${url}`, headers: { 'x-api-key': key }, payload });
  const postBatch = async (payload: object) => {
    const res = await post('/batch', payload);
    if (res.statusCode === 200) {
      for (const { notification } of res.json().results) if (notification) createdNotificationIds.push(notification.id);
    }
    return res;
  };
  const LONG = 'x'.repeat(5000);

  // Each request has a second mistake that must stay unreported: the first check wins.
  test.each<[string, object, object]>([
    ['priority before topic', { priority: 'high', topic: 'x'.repeat(81) }, { error: 'invalid_priority' }],
    ['topic before the target', { topic: 'x'.repeat(81) }, { error: 'invalid_topic' }],
    ['target before the length', { message: LONG }, { error: 'phone_message_required' }],
    ['length before the phone', { message: LONG, phone: '1' }, { error: 'message_too_long', maxLength: 4096 }],
    ['phone and recipient together', { message: 'x', phone: USER_PHONE, recipient: { phone: USER_PHONE } }, { error: 'invalid_recipient' }],
    ['two selectors', { message: 'x', recipient: { phone: USER_PHONE, nip: '1' } }, { error: 'invalid_recipient' }],
    ['recipient before the callback', { message: 'x', phone: '628000000001', callbackUrl: 'ftp://x' }, { error: 'unknown_user' }],
  ])('POST names one mistake: %s', async (_name, payload, body) => {
    const res = await post('', payload);
    assert.equal(res.statusCode, 400, res.body);
    assert.deepEqual(res.json(), body);
  });

  test('a queued message is audited even when reading it back fails', async () => {
    vi.spyOn(notifications, 'getNotification').mockRejectedValueOnce(new Error('db down'));
    const idempotencyKey = `idem-audit-${RUN}`;
    assert.equal((await post('', { phone: USER_PHONE, message: 'x', idempotencyKey })).statusCode, 500);
    const { id } = await getPrisma().notification.findFirstOrThrow({ where: { idempotencyKey } });
    createdNotificationIds.push(id);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id } });
    assert.equal(audit?.action, 'notification_create');
  });

  test('a repeated idempotency key wins over a bad callback, but not over an unknown recipient', async () => {
    const idempotencyKey = `idem-order-${RUN}`;
    const first = await post('', { phone: USER_PHONE, message: 'x', idempotencyKey });
    const { id } = first.json().notification;
    createdNotificationIds.push(id);
    const again = await post('', { phone: USER_PHONE, message: 'lain', idempotencyKey, callbackUrl: 'http://127.0.0.1/' });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().notification.id, id);
    const unknown = await post('', { phone: '628000000001', message: 'x', idempotencyKey });
    assert.equal(unknown.json().error, 'unknown_user');
    // In a batch the key is looked up first.
    const batch = await postBatch({ items: [{ phone: '628000000001', message: 'x', idempotencyKey }] });
    assert.deepEqual(batch.json().summary, { total: 1, queued: 0, deduplicated: 1, failed: 0 });
    assert.equal(batch.json().results[0].notification.id, id);
  });

  test.each<[string, object, number, object]>([
    ['no items', {}, 400, { error: 'batch_items_required' }],
    ['an empty list', { items: [] }, 400, { error: 'batch_items_required' }],
    ['101 items', { items: Array(101).fill({}), priority: 'high' }, 400, { error: 'batch_too_large', maxItems: 100 }],
    ['a wrong default priority', { items: [{}], priority: 'high', topic: 'x'.repeat(81) }, 400, { error: 'invalid_priority' }],
    ['a long default topic', { items: [{}], topic: 'x'.repeat(81), callbackUrl: 'ftp://x' }, 400, { error: 'invalid_topic' }],
    ['a wrong default callback', { items: [{}], callbackUrl: 'ftp://x' }, 400, { error: 'invalid_callback_url' }],
    ['an unsafe default callback', { items: [{}], callbackUrl: 'http://127.0.0.1/' }, 400, { error: 'unsafe_callback_url' }],
  ])('batch with %s is refused as a whole', async (_name, payload, status, body) => {
    const res = await postBatch(payload);
    assert.equal(res.statusCode, status, res.body);
    assert.deepEqual(res.json(), body);
  });

  describe('a callback nobody can sign', () => {
    const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
    const callbackUrl = 'https://93.184.216.34/cb';
    const refused = { error: 'callback_secret_missing' };
    const setKey = (data: { webhookSecretEnc?: string | null; defaultCallbackUrl?: string | null }) =>
      getPrisma().apiKey.update({ where: { id: keyWriteId }, data });
    let original: string;

    beforeEach(() => {
      original = mutableEnv.NOTIFY_WEBHOOK_SECRET;
      mutableEnv.NOTIFY_WEBHOOK_SECRET = ' ';
    });
    afterEach(async () => {
      mutableEnv.NOTIFY_WEBHOOK_SECRET = original;
      await setKey({ webhookSecretEnc: null, defaultCallbackUrl: null });
    });

    test('is refused before anything is stored, and accepted once the application has a secret', async () => {
      const stored = () => getPrisma().notification.count({ where: { phone: USER_PHONE } });
      const before = await stored();
      const body = { phone: USER_PHONE, message: 'x', callbackUrl };
      const res = await post('', body);
      assert.equal(res.statusCode, 409, res.body);
      assert.deepEqual(res.json(), refused);

      // A secret that no longer decrypts is as good as none.
      await setKey({ webhookSecretEnc: 'v1:bad:bad:bad' });
      assert.deepEqual((await post('', body)).json(), refused);

      // The application's default callback counts too.
      await setKey({ webhookSecretEnc: null, defaultCallbackUrl: callbackUrl });
      assert.deepEqual((await post('', { phone: USER_PHONE, message: 'x' })).json(), refused);
      assert.equal(await stored(), before);

      await setKey({ webhookSecretEnc: encryptWebhookSecret('whsec_test') });
      const accepted = await post('', body);
      assert.equal(accepted.statusCode, 200, accepted.body);
      createdNotificationIds.push(accepted.json().notification.id);
    });

    test('leaves messages without a callback, and replays, alone', async () => {
      const idempotencyKey = `unsigned-${RUN}`;
      const first = await post('', { phone: USER_PHONE, message: 'x', idempotencyKey });
      assert.equal(first.statusCode, 200, first.body);
      const { id } = first.json().notification;
      createdNotificationIds.push(id);
      const replay = await post('', { phone: USER_PHONE, message: 'x', idempotencyKey, callbackUrl });
      assert.equal(replay.json().notification.id, id);

      const batch = await postBatch({
        items: [
          { phone: USER_PHONE, message: 'x', idempotencyKey, callbackUrl },
          { phone: USER_PHONE, message: 'x', idempotencyKey: `${idempotencyKey}-cb`, callbackUrl },
          { phone: USER_PHONE, message: 'x', idempotencyKey: `${idempotencyKey}-plain` },
        ],
      });
      assert.deepEqual(batch.json().summary, { total: 3, queued: 1, deduplicated: 1, failed: 1 });
      assert.deepEqual(batch.json().results[1], { index: 1, ok: false, ...refused, idempotencyKey: `${idempotencyKey}-cb` });
      createdNotificationIds.push(batch.json().results[2].notification.id);
    });
  });

  test('batch reports each item on its own, in order, and audits only the totals', async () => {
    vi.spyOn(notificationQueue, 'enqueueNotification').mockRejectedValueOnce(new Error('redis down'));
    const key = (name: string) => `${name}-${RUN}`;
    const to = { recipient: { phone: USER_PHONE } };
    const callbackUrl = 'https://93.184.216.34/default';
    const res = await postBatch({
      topic: 'Bawaan',
      priority: 'urgent',
      callbackUrl,
      items: [
        { ...to, message: 'antrean mati', idempotencyKey: key('down') },
        { ...to, message: 'x', idempotencyKey: '  ' },
        { priority: 'high', idempotencyKey: key('message') },
        { ...to, message: 'x', priority: 'high', topic: 'x'.repeat(81), idempotencyKey: key('priority') },
        { ...to, message: LONG, topic: 'x'.repeat(81), idempotencyKey: key('topic') },
        { message: LONG, idempotencyKey: key('length') },
        { message: 'x', idempotencyKey: key('target') },
        { message: 'x', phone: '1', idempotencyKey: key('phone') },
        { message: 'x', phone: '628000000001', callbackUrl: 'ftp://x', idempotencyKey: key('unknown') },
        { ...to, message: 'x', callbackUrl: 'http://10.0.0.5/', idempotencyKey: key('unsafe') },
        { ...to, message: 'x', callbackUrl: 'ftp://x', idempotencyKey: key('scheme') },
        { ...to, message: ' satu ', idempotencyKey: ` ${key('ok')} ` },
        { ...to, message: 'dua', topic: 'Sendiri', priority: 'normal', callbackUrl: 'https://93.184.216.34/own', idempotencyKey: key('own') },
        { ...to, message: 'tiga', idempotencyKey: key('ok') },
      ],
    });
    assert.equal(res.statusCode, 200, res.body);
    const { ok, summary, results } = res.json();
    assert.equal(ok, true);
    assert.deepEqual(summary, { total: 14, queued: 2, deduplicated: 1, failed: 11 });
    const failure = (index: number, error: string, name: string) => ({ index, ok: false, error, idempotencyKey: key(name) });
    assert.deepEqual(results.slice(0, 11), [
      failure(0, 'enqueue_failed', 'down'),
      { index: 1, ok: false, error: 'idempotency_key_required' },
      failure(2, 'message_required', 'message'),
      failure(3, 'invalid_priority', 'priority'),
      failure(4, 'invalid_topic', 'topic'),
      failure(5, 'message_too_long', 'length'),
      failure(6, 'invalid_recipient', 'target'),
      failure(7, 'invalid_phone', 'phone'),
      failure(8, 'unknown_user', 'unknown'),
      failure(9, 'unsafe_callback_url', 'unsafe'),
      failure(10, 'invalid_callback_url', 'scheme'),
    ]);
    const [plain, own, repeated] = results.slice(11);
    assert.equal(plain.deduplicated, false);
    assert.equal(plain.notification.message, '*[Bawaan]*\nsatu');
    assert.equal(plain.notification.callbackUrl, callbackUrl);
    assert.equal(plain.notification.idempotencyKey, key('ok'));
    assert.equal(own.notification.message, '*[Sendiri]*\ndua');
    assert.equal(own.notification.callbackUrl, 'https://93.184.216.34/own');
    assert.equal(repeated.deduplicated, true);
    assert.equal(repeated.notification.id, plain.notification.id);

    const jobs = await notificationQueue.getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized']);
    const lane = (id: string) => jobs.find((job) => job.data.notificationId === id)?.data.priority;
    assert.equal(lane(plain.notification.id), 'urgent');
    assert.equal(lane(own.notification.id), 'normal');

    const down = await getPrisma().notification.findFirstOrThrow({ where: { message: { endsWith: 'antrean mati' }, phone: USER_PHONE } });
    createdNotificationIds.push(down.id);
    assert.equal(down.status, 'FAILED');
    assert.equal(down.idempotencyKey, null);
    const audits = await getPrisma().adminAuditLog.findMany({ where: { actorApiKeyId: keyWriteId, action: 'notification_batch_create' }, orderBy: { createdAt: 'desc' } });
    assert.deepEqual(audits[0]?.metadata, summary);
    assert.equal(audits[0]?.targetId, null);
  });

  test('a negative page size reads as 1, and 0 as the default', async () => {
    const list = async (take: string) =>
      (await app.inject({ url: `/api/v1/notifications?take=${take}`, headers: { 'x-api-key': KEY_WRITE } })).json();
    const { id } = (await post('', { phone: USER_PHONE, message: 'a' })).json().notification;
    createdNotificationIds.push(id, (await post('', { phone: USER_PHONE, message: 'b' })).json().notification.id);
    const page = await list('-5');
    assert.equal(page.items.length, 1);
    assert.equal(page.nextCursor !== null, true);
    assert.equal((await list('0')).items.length > 1, true);
  });
});
