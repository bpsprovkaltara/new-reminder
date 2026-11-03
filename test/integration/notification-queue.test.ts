import { test, beforeAll, afterAll, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
// The service imports `lookup` from node:dns/promises: spy on that module (real lookup unless a test overrides it).
vi.mock('node:dns/promises', { spy: true });

// Audit C2: integration coverage for the notification worker — SLA expiry,
// 463 suppression skip, SENT transition, and the one-shot msgid→notification
// mapping consumed by the ack-463 reconciler.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
});

import type { Job } from 'bullmq';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { env } from '../../src/config/env';
import { closeNotificationQueue, _test as queueTest, type NotificationJobPayload } from '../../src/queues/notification-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';
import { takeNotificationMsgId } from '../../src/infra/notification-msgid-map';

const PHONE = '628120000002';

function fakeJob(data: Partial<NotificationJobPayload>): Job<NotificationJobPayload> {
  return {
    id: 'notif-job-1',
    data: {
      notificationId: 'notif-1',
      phone: PHONE,
      message: 'tes',
      expiresAtMs: Date.now() + 10 * 60_000,
      ...data,
    },
  } as unknown as Job<NotificationJobPayload>;
}

let statusUpdates: Array<Record<string, unknown>> = [];

beforeAll(() => {
  waTest.setIsReady(true);
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.notification = {
    ...prisma.notification,
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      statusUpdates.push({ id: where.id, ...data });
      return {};
    },
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => null,
  };
});

afterAll(async () => {
  waTest.setSendMessageOverride(null);
  await clearReachOut(PHONE);
  await closeNotificationQueue();
  await closeRedis();
});

test('job melewati SLA → EXPIRED tanpa dikirim', async () => {
  statusUpdates = [];
  let sendCalls = 0;
  waTest.setSendMessageOverride(async () => {
    sendCalls += 1;
    return { key: { id: 'x' } };
  });

  await queueTest.processNotificationJob(fakeJob({ expiresAtMs: Date.now() - 60_000 }));

  assert.equal(sendCalls, 0);
  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'EXPIRED');
  assert.equal(last.lastError, 'sla_expired');
});

test('phone terblokir ack 463 → FAILED reachout_restricted tanpa dikirim', async () => {
  statusUpdates = [];
  await blockReachOut(PHONE, 60_000);

  await queueTest.processNotificationJob(fakeJob({}));

  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'FAILED');
  assert.equal(last.lastError, 'reachout_restricted');
  await clearReachOut(PHONE);
});

test('kirim sukses → SENT dan mapping msgId tersimpan serta terkonsumsi sekali', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => ({ key: { id: `wa-${PHONE}-probe` } }));

  await queueTest.processNotificationJob(fakeJob({}));

  assert.equal(statusUpdates.at(-1)!.status, 'SENT');

  // The set is fire-and-forget inside the worker; poll briefly for it.
  let first: string | null = null;
  for (let i = 0; i < 50 && first === null; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    first = await takeNotificationMsgId(`wa-${PHONE}-probe`);
  }
  assert.equal(first, 'notif-1', 'mapping harus mengembalikan notification id');
  const second = await takeNotificationMsgId(`wa-${PHONE}-probe`);
  assert.equal(second, null, 'mapping harus dikonsumsi sekali pakai');
});

test('webhook: DNS gagal sementara → attempt dicatat failed dan job dilempar untuk retry', async () => {
  statusUpdates = [];
  onTestFinished(() => vi.mocked(lookup).mockReset());
  // Set on env directly: imports are hoisted, so process.env assignments here run after env.ts loads.
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const originalSecret = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  onTestFinished(() => { mutableEnv.NOTIFY_WEBHOOK_SECRET = originalSecret; });
  vi.mocked(lookup).mockImplementation(async () => {
    throw Object.assign(new Error('getaddrinfo EAI_AGAIN hooks.example.com'), { code: 'EAI_AGAIN' });
  });
  const job = {
    id: 'webhook-job-1',
    attemptsMade: 0,
    data: { notificationId: 'notif-1', phone: PHONE, status: 'SENT', callbackUrl: 'https://hooks.example.com/cb' },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];

  await assert.rejects(queueTest.processNotificationWebhookJob(job), /callback dns unavailable/);

  const recorded = statusUpdates.at(-1)!;
  assert.equal(recorded.callbackStatus, 'failed', 'bukan blocked: DNS sementara tidak permanen');
  assert.equal(recorded.callbackAttempts, 1);
});
