import { test, beforeAll, afterAll, beforeEach, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
vi.mock('node:dns/promises', { spy: true });

vi.hoisted(() => {
  process.env.THROTTLE_PROFILE = 'trusted';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
});

import type { Job } from 'bullmq';
import * as db from '../../src/db/database';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { env } from '../../src/config/env';
import {
  _test as queueTest,
  closeNotificationQueue,
  enqueueNotification,
  enqueueBroadcast,
  enqueueNotificationWebhook,
  getNotificationQueue,
  getWebhookQueue,
  pauseNotificationWorker,
  resumeNotificationWorker,
  startNotificationWorker,
  startNotificationWebhookWorker,
  shouldCountWebhookExhausted,
  type NotificationJobPayload,
  type NotificationWebhookJobPayload,
} from '../../src/queues/notification-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { blockReachOut, clearReachOut, isReachOutBlocked } from '../../src/infra/reachout-suppression';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';

const PHONE = '628120000033';

function fakeNotifyJob(data: Partial<NotificationJobPayload>): Job<NotificationJobPayload> {
  return {
    id: 'deep-notify-1',
    data: {
      notificationId: 'deep-notif-1',
      phone: PHONE,
      message: 'deep',
      expiresAtMs: Date.now() + 600_000,
      ...data,
    },
  } as unknown as Job<NotificationJobPayload>;
}

beforeAll(async () => {
  await db.connect();
  await db.upsertUser(PHONE, 'Deep Notify', 'user');
  waTest.setIsReady(true);
});

beforeEach(() => {
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-deep-1' } }));
});

afterAll(async () => {
  waTest.setSendMessageOverride(null);
  await closeNotificationQueue();
  await closeRedis();
  await db.close();
});

test('enqueueNotification menempatkan job di Redis dengan jobId stabil', async () => {
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'queue probe',
    idempotencyKey: `deep-enq-${Date.now()}`,
  });
  await enqueueNotification({
    notificationId: row.id,
    phone: PHONE,
    message: 'queue probe',
  });
  const q = getNotificationQueue();
  const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
  const match = jobs.find((j) => j.data.notificationId === row.id);
  assert.ok(match, 'job BullMQ harus ada');
  assert.match(String(match?.id), new RegExp(`notify\\|.*\\|${row.id}`));
  if (match?.id) await q.remove(match.id);
});

test('SLA expired dengan callback mengantri webhook EXPIRED', async () => {
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'sla deep',
    idempotencyKey: `deep-sla-${Date.now()}`,
    callbackUrl: 'https://example.com/hooks/expired',
  });
  await queueTest.processNotificationJob(
    fakeNotifyJob({
      notificationId: row.id,
      expiresAtMs: Date.now() - 1,
      callbackUrl: 'https://example.com/hooks/expired',
    }),
  );
  const wh = getWebhookQueue();
  const job = await wh.getJob(`webhook|${row.id}|EXPIRED`);
  assert.ok(job, 'webhook job EXPIRED harus terbuat');
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.status, 'EXPIRED');
  if (job.id) await wh.remove(job.id);
});

test('blok 463 dengan callbackUrl mengantri webhook FAILED tanpa dikirim', async () => {
  const phone = `6281400${String(Date.now()).slice(-6)}`;
  await db.upsertUser(phone, 'Notify 463', 'user');
  onTestFinished(async () => {
    await clearReachOut(phone);
  });
  let sendCalls = 0;
  waTest.setSendMessageOverride(async () => {
    sendCalls += 1;
    return { key: { id: 'nope' } };
  });
  const row = await db.createNotificationQueued({
    phone,
    message: '463 cb',
    idempotencyKey: `deep-463-${Date.now()}`,
    callbackUrl: 'https://example.com/hooks/failed',
  });
  await blockReachOut(phone, 60_000);
  await queueTest.processNotificationJob(
    fakeNotifyJob({
      notificationId: row.id,
      phone,
      callbackUrl: 'https://example.com/hooks/failed',
    }),
  );
  assert.equal(sendCalls, 0);
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.status, 'FAILED');
  assert.equal(updated?.lastError, 'reachout_restricted');
  const wh = getWebhookQueue();
  const job = await wh.getJob(`webhook|${row.id}|FAILED`);
  assert.ok(job, 'webhook job FAILED harus terbuat');
  if (job?.id) await wh.remove(job.id);
});

test('kirim gagal dengan callbackUrl mengantri webhook FAILED', async () => {
  const phone = `6281401${String(Date.now()).slice(-6)}`;
  await db.upsertUser(phone, 'Notify Fail', 'user');
  waTest.setSendMessageOverride(async () => {
    throw new Error('WhatsApp send failed');
  });
  const row = await db.createNotificationQueued({
    phone,
    message: 'fail cb',
    idempotencyKey: `deep-fail-${Date.now()}`,
    callbackUrl: 'https://example.com/hooks/send-fail',
  });
  await assert.rejects(
    queueTest.processNotificationJob(
      fakeNotifyJob({
        notificationId: row.id,
        phone,
        callbackUrl: 'https://example.com/hooks/send-fail',
      }),
    ),
    /WhatsApp send failed/,
  );
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.status, 'FAILED');
  assert.match(updated?.lastError ?? '', /WhatsApp send failed/);
  const wh = getWebhookQueue();
  const job = await wh.getJob(`webhook|${row.id}|FAILED`);
  assert.ok(job, 'webhook job FAILED harus terbuat');
  if (job?.id) await wh.remove(job.id);
});

test('pesan masuk mengangkat blok 463 sehingga notifikasi SENT', async () => {
  const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
  await db.upsertUser(phone, 'Notify Lift', 'user');
  await db.promoteUserToVerified(phone);
  onTestFinished(async () => {
    await clearReachOut(phone);
  });
  let sendCalls = 0;
  waTest.setSendMessageOverride(async () => {
    sendCalls += 1;
    return { key: { id: 'wa-lift-1' } };
  });
  const row = await db.createNotificationQueued({
    phone,
    message: 'lift 463',
    idempotencyKey: `deep-lift-${Date.now()}`,
  });
  await blockReachOut(phone, 60_000);
  assert.equal(await isReachOutBlocked(phone), true);

  const replies: string[] = [];
  const msg: IncomingMessage = {
    id: `lift-notif-${phone}`,
    from: `${phone}@s.whatsapp.net`,
    body: 'halo',
    type: 'chat',
    selectedButtonId: null,
    selectedRowId: null,
    raw: {},
    getContact: async () => ({ number: '', id: { user: '' } }),
    reply: async (text: string) => {
      replies.push(text);
    },
  };
  await handleMessage(msg);
  for (let i = 0; i < 30; i += 1) {
    if (!(await isReachOutBlocked(phone))) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(await isReachOutBlocked(phone), false);

  await queueTest.processNotificationJob(fakeNotifyJob({ notificationId: row.id, phone }));
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.status, 'SENT');
  assert.equal(sendCalls, 1);
});

test('webhook callbackUrl loopback dicatat blocked dan tidak dilempar', async () => {
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string; NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS: boolean };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  const prevAllow = mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = false;
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
    mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = prevAllow;
  });
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'ssrf',
    idempotencyKey: `deep-ssrf-${Date.now()}`,
    callbackUrl: 'http://127.0.0.1/private',
  });
  const job = {
    id: 'wh-ssrf',
    attemptsMade: 0,
    data: {
      notificationId: row.id,
      phone: PHONE,
      status: 'FAILED',
      callbackUrl: 'http://127.0.0.1/private',
    } satisfies NotificationWebhookJobPayload,
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.callbackStatus, 'blocked');
  assert.equal(updated?.callbackAttempts, 1);
});

test('kirim sukses dengan callback mengantri webhook SENT', async () => {
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'sent cb',
    idempotencyKey: `deep-sent-${Date.now()}`,
    callbackUrl: 'https://example.com/hooks/sent',
  });
  await queueTest.processNotificationJob(
    fakeNotifyJob({ notificationId: row.id, callbackUrl: 'https://example.com/hooks/sent' }),
  );
  const wh = getWebhookQueue();
  const job = await wh.getJob(`webhook|${row.id}|SENT`);
  assert.ok(job);
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.status, 'SENT');
  if (job?.id) await wh.remove(job.id);
});

test('webhook HTTP 200 → callbackStatus delivered di DB', async () => {
  onTestFinished(() => vi.mocked(lookup).mockReset());
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
  });
  vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'cb ok',
    idempotencyKey: `deep-cb-${Date.now()}`,
    callbackUrl: 'https://example.com/hook',
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('ok', { status: 200 });
  onTestFinished(() => {
    globalThis.fetch = originalFetch;
  });
  const job = {
    id: 'wh-delivered',
    attemptsMade: 0,
    data: {
      notificationId: row.id,
      phone: PHONE,
      status: 'SENT',
      callbackUrl: 'https://example.com/hook',
      sentAtIso: new Date().toISOString(),
    } satisfies NotificationWebhookJobPayload,
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.callbackStatus, 'delivered');
  assert.equal(updated?.callbackAttempts, 1);
});

test('enqueueBroadcast membuat satu notification per nomor', async () => {
  const phones = [`6281300${Date.now()}1`, `6281300${Date.now()}2`];
  for (const phone of phones) {
    await db.upsertUser(phone, 'Blast', 'user');
  }
  const { enqueued, notificationIds } = await enqueueBroadcast({
    phones,
    message: 'blast deep',
  });
  assert.equal(enqueued, 2);
  assert.equal(notificationIds.length, 2);
  for (const id of notificationIds) {
    const row = await db.getNotification(id);
    assert.equal(row?.status, 'QUEUED');
  }
  const q = getNotificationQueue();
  const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
  assert.ok(jobs.some((j) => notificationIds.includes(j.data.notificationId)));
});

test('setNotificationBullJobId dipanggil saat job punya id', async () => {
  const row = await db.createNotificationQueued({
    phone: PHONE,
    message: 'bull',
    idempotencyKey: `deep-bull-${Date.now()}`,
  });
  await queueTest.processNotificationJob(fakeNotifyJob({ notificationId: row.id }));
  const updated = await db.getNotification(row.id);
  assert.equal(updated?.bullJobId, 'deep-notify-1');
});

// BullMQ Worker.emit tidak memicu listener 'failed' terdaftar di Bun+Vitest.
test.todo('notification worker failed handler: QUEUED → FAILED setelah retry habis (perlu job nyata)');

test('pause dan resume worker tanpa error', async () => {
  await closeNotificationQueue().catch(() => {});
  startNotificationWorker();
  startNotificationWebhookWorker();
  await pauseNotificationWorker();
  await resumeNotificationWorker();
  await closeNotificationQueue();
});

test('enqueueNotificationWebhook idempoten per status', async () => {
  const payload: NotificationWebhookJobPayload = {
    notificationId: 'wh-idem',
    phone: PHONE,
    status: 'FAILED',
    callbackUrl: 'https://example.com/x',
    error: 'x',
  };
  await enqueueNotificationWebhook(payload);
  await enqueueNotificationWebhook(payload);
  const wh = getWebhookQueue();
  const job = await wh.getJob('webhook|wh-idem|FAILED');
  assert.ok(job);
  if (job?.id) await wh.remove(job.id);
});

test('shouldCountWebhookExhausted boundary', () => {
  assert.equal(shouldCountWebhookExhausted(2, 3), false);
  assert.equal(shouldCountWebhookExhausted(3, 3), true);
});