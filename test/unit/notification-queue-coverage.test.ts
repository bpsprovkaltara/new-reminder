import { test, vi, beforeAll, beforeEach, afterAll, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
vi.mock('node:dns/promises', { spy: true });

vi.mock('../../src/infra/outbound-throttle', () => ({
  throttleOutboundPerPhone: vi.fn(async () => {}),
  throttleOutboundForRecipient: vi.fn(async () => 0),
  isVerifiedContact: vi.fn(() => false),
  resolveTrustedRecipient: vi.fn(async () => false),
  throttleSend: vi.fn(async () => {}),
}));

vi.mock('../../src/infra/reachout-suppression', () => ({
  isReachOutBlocked: vi.fn(async () => false),
}));

vi.mock('../../src/infra/redis', () => ({
  duplicateRedis: () => ({}),
  BULLMQ_PREFIX: 'unit',
  REDIS_KEY_PREFIX: 'unit:',
  closeRedis: async () => {},
}));

vi.hoisted(() => {
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
});

import type { Job } from 'bullmq';
import { getPrisma } from '../../src/infra/prisma';
import { env } from '../../src/config/env';
import { _test as queueTest, type NotificationJobPayload } from '../../src/queues/notification-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { isReachOutBlocked } from '../../src/infra/reachout-suppression';

const PHONE = '628120000009';

function fakeJob(data: Partial<NotificationJobPayload>): Job<NotificationJobPayload> {
  return {
    id: 'job-cov-1',
    data: {
      notificationId: 'notif-cov-1',
      phone: PHONE,
      message: 'hi',
      expiresAtMs: Date.now() + 600_000,
      ...data,
    },
  } as unknown as Job<NotificationJobPayload>;
}

let statusUpdates: Array<Record<string, unknown>> = [];

beforeAll(() => {
  waTest.setIsReady(true);
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.notification = {
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      statusUpdates.push({ id: where.id, ...data });
      return {};
    },
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => null,
  };
});

beforeEach(() => {
  waTest.setIsReady(true);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
  statusUpdates = [];
});

afterAll(() => {
  waTest.setSendMessageOverride(null);
});

test('WhatsApp not ready → error before terminal status write', async () => {
  statusUpdates = [];
  waTest.setIsReady(false);
  try {
    await assert.rejects(
      () => queueTest.processNotificationJob(fakeJob({})),
      /WhatsApp not ready/,
    );
    const terminal = statusUpdates.filter((u) =>
      ['SENT', 'FAILED', 'EXPIRED'].includes(String(u.status)),
    );
    assert.equal(terminal.length, 0);
  } finally {
    waTest.setIsReady(true);
  }
});

test('send failure → FAILED and rethrows for BullMQ retry', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => {
    throw new Error('send broke');
  });
  await assert.rejects(
    () => queueTest.processNotificationJob(fakeJob({})),
    /send broke/,
  );
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
});

test('null send result → FAILED', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => null);
  await assert.rejects(
    () => queueTest.processNotificationJob(fakeJob({})),
    /WhatsApp send failed/,
  );
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
});

test('reachout blocked → FAILED without sending', async () => {
  statusUpdates = [];
  vi.mocked(isReachOutBlocked).mockResolvedValueOnce(true);
  let sends = 0;
  waTest.setSendMessageOverride(async () => {
    sends += 1;
    return { key: { id: 'x' } };
  });
  await queueTest.processNotificationJob(fakeJob({}));
  assert.equal(sends, 0);
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  assert.equal(statusUpdates.at(-1)!.lastError, 'reachout_restricted');
});

test('webhook: empty secret skips delivery', async () => {
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = '   ';
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
  });
  const job = {
    id: 'wh-1',
    attemptsMade: 0,
    data: {
      notificationId: 'n-1',
      phone: PHONE,
      status: 'SENT',
      callbackUrl: 'https://hooks.example.com/cb',
    },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
});

test('webhook: unsafe callback is blocked permanently', async () => {
  statusUpdates = [];
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string; NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS: boolean };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  const prevAllow = mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = false;
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
    mutableEnv.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = prevAllow;
  });
  statusUpdates = [];
  const job = {
    id: 'wh-2',
    attemptsMade: 1,
    data: {
      notificationId: 'n-2',
      phone: PHONE,
      status: 'FAILED',
      callbackUrl: 'http://127.0.0.1/private',
    },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
  assert.equal(statusUpdates.at(-1)?.callbackStatus, 'blocked');
});

test('SLA expiry → EXPIRED without a transport call', async () => {
  statusUpdates = [];
  let sends = 0;
  waTest.setSendMessageOverride(async () => {
    sends += 1;
    return { key: { id: 'late' } };
  });
  await queueTest.processNotificationJob(fakeJob({ expiresAtMs: Date.now() - 1 }));
  assert.equal(sends, 0);
  assert.equal(statusUpdates.at(-1)!.status, 'EXPIRED');
  assert.equal(statusUpdates.at(-1)!.lastError, 'sla_expired');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
});

test('job without id still sends', async () => {
  statusUpdates = [];
  const job = fakeJob({});
  (job as { id?: string }).id = undefined;
  await queueTest.processNotificationJob(job);
  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
});

test('send success → SENT', async () => {
  statusUpdates = [];
  await queueTest.processNotificationJob(fakeJob({}));
  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
});

test('send success without wa message id still marks SENT', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => ({ key: { id: null } }));
  await queueTest.processNotificationJob(fakeJob({}));
  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
});

test('non-Error send failure stringifies the reason', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => {
    throw 'plain-fail';
  });
  await assert.rejects(() => queueTest.processNotificationJob(fakeJob({})), /plain-fail/);
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  assert.equal(statusUpdates.at(-1)!.lastError, 'plain-fail');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'ok' } }));
});

test('webhook: HTTP error throws and records failed attempt', async () => {
  statusUpdates = [];
  onTestFinished(() => vi.mocked(lookup).mockReset());
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
  });
  vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 500 });
  onTestFinished(() => {
    globalThis.fetch = originalFetch;
  });
  const job = {
    id: 'wh-3',
    attemptsMade: 0,
    data: {
      notificationId: 'n-3',
      phone: PHONE,
      status: 'SENT',
      callbackUrl: 'https://example.com/hook',
      sentAtIso: new Date().toISOString(),
    },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await assert.rejects(
    () => queueTest.processNotificationWebhookJob(job),
    /Webhook HTTP 500/,
  );
  assert.equal(statusUpdates.at(-1)?.callbackStatus, 'failed');
});

test('webhook: HTTP 200 records delivered', async () => {
  statusUpdates = [];
  onTestFinished(() => vi.mocked(lookup).mockReset());
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = 'webhook-test-secret';
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
  });
  vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('ok', { status: 200 });
  onTestFinished(() => {
    globalThis.fetch = originalFetch;
  });
  const job = {
    id: 'wh-4',
    attemptsMade: 0,
    data: {
      notificationId: 'n-4',
      phone: PHONE,
      status: 'SENT',
      callbackUrl: 'https://example.com/hook',
      sentAtIso: new Date().toISOString(),
    },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
  assert.equal(statusUpdates.at(-1)?.callbackStatus, 'delivered');
});

test('webhook empty secret returns without recording a callback', async () => {
  statusUpdates = [];
  const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
  const prev = mutableEnv.NOTIFY_WEBHOOK_SECRET;
  mutableEnv.NOTIFY_WEBHOOK_SECRET = '   ';
  onTestFinished(() => {
    mutableEnv.NOTIFY_WEBHOOK_SECRET = prev;
  });
  const job = {
    id: 'wh-empty',
    attemptsMade: 0,
    data: {
      notificationId: 'n-empty',
      phone: PHONE,
      status: 'SENT',
      callbackUrl: 'https://hooks.example.com/cb',
    },
  } as unknown as Parameters<typeof queueTest.processNotificationWebhookJob>[0];
  await queueTest.processNotificationWebhookJob(job);
  assert.equal(statusUpdates.length, 0);
});