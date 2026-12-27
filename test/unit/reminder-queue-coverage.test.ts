import { test, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import assert from 'node:assert/strict';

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
import {
  _test as queueTest,
  initialDispatchKey,
  markDeliveryTerminalOnRetryExhaustion,
  pauseReminderWorker,
  reminderSlaMs,
  resumeReminderWorker,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { isReachOutBlocked } from '../../src/infra/reachout-suppression';

const PHONE = '628120000008';
const FUTURE = Date.now() + 600_000;
const DATE = '2026-08-25';

function fakeJob(data: ReminderJobPayload): Job<ReminderJobPayload> {
  return { id: 'rem-cov-1', data } as unknown as Job<ReminderJobPayload>;
}

const initialPayload: ReminderJobPayload = {
  kind: 'initial',
  phone: PHONE,
  reminderId: 'absen_pagi',
  name: 'Andi',
  maxFollowups: 2,
  date: DATE,
  expiresAtMs: FUTURE,
  deliveryId: 'delivery-cov-1',
};

let statusUpdates: Array<Record<string, unknown>> = [];

function mountPrisma(finalStatus: string | null = 'QUEUED') {
  const prisma = getPrisma() as unknown as Record<string, any>;
  statusUpdates = [];
  prisma.reminderDelivery = {
    findUnique: async () => (finalStatus ? { status: finalStatus, botId: 'bot_default' } : null),
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      statusUpdates.push({ id: where.id, ...data });
      return {};
    },
    updateMany: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      statusUpdates.push({ id: where.id, ...data });
      return { count: 1 };
    },
  };
  prisma.whatsappBot = {
    findUnique: async () => ({ id: 'bot_default', status: 'active', phone: '6280000000001' }),
  };
  const pagiDef = {
    id: 'absen_pagi',
    title: 'Absen',
    messageTemplate: 'Hai {name} — {title}',
    days: '[1,2,3,4,5]',
    time: '07:00',
    target: 'all_active',
    maxFollowups: 2,
    isActive: true,
  };
  prisma.reminderDefinition = {
    findMany: async () => [pagiDef],
    findFirst: async ({ where }: { where?: { id?: string } }) =>
      !where?.id || where.id === pagiDef.id ? pagiDef : null,
  };
  prisma.leaveRequest = { findMany: async () => [] };
  prisma.reminderCompletion = { findUnique: async () => null };
  prisma.attendanceLog = { findUnique: async () => null };
  prisma.autoResendState = {
    upsert: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
    findMany: async () => [],
    updateMany: async () => ({ count: 0 }),
  };
}

beforeAll(() => {
  mountPrisma();
});

beforeEach(() => {
  waTest.setIsReady(true);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
  vi.mocked(isReachOutBlocked).mockResolvedValue(false);
  mountPrisma();
});

afterAll(() => {
  waTest.setSendMessageOverride(null);
});

test('initialDispatchKey stabilizes phone colon for BullMQ idempotency', () => {
  assert.equal(
    initialDispatchKey('6281:0001', 'r1', DATE),
    `initial|6281_0001|r1|${DATE}`,
  );
});

test('reminderSlaMs reflects env minutes', () => {
  assert.ok(reminderSlaMs() > 0);
});

test('final delivery is never sent again', async () => {
  mountPrisma('SENT');
  let sends = 0;
  waTest.setSendMessageOverride(async () => {
    sends += 1;
    return { key: { id: 'x' } };
  });
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(sends, 0);
  assert.equal(statusUpdates.length, 0);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});

test('missing reminder definition → SKIPPED reminder_missing', async () => {
  mountPrisma();
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderDefinition.findMany = async () => [];
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'reminder_missing');
  mountPrisma();
});

test('followup send success → SENT with incremented followup count', async () => {
  mountPrisma();
  const followup: ReminderJobPayload = {
    kind: 'followup',
    phone: PHONE,
    reminderId: 'absen_pagi',
    date: DATE,
    idempotencyKey: `${PHONE}|${DATE}|absen_pagi|2`,
    message: 'Follow up text',
    expiresAtMs: FUTURE,
    maxFollowups: 3,
    name: 'Andi',
    reminderTitle: 'Absen',
    prevFollowupCount: 1,
    deliveryId: 'delivery-cov-2',
  };
  await queueTest.processReminderJob(fakeJob(followup));
  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
});

test('beforeSend SLA expiry → EXPIRED without transport call', async () => {
  mountPrisma();
  const expired = Date.now() - 1;
  let sends = 0;
  waTest.setSendMessageOverride(async (_phone: string, _msg: string, opts?: { beforeSend?: () => Promise<boolean> }) => {
    if (opts?.beforeSend) await opts.beforeSend();
    sends += 1;
    return { key: { id: 'late' } };
  });
  await queueTest.processReminderJob(fakeJob({ ...initialPayload, expiresAtMs: expired }));
  assert.equal(sends, 0);
  assert.equal(statusUpdates.at(-1)!.status, 'EXPIRED');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});

test('beforeSend reachout block → SKIPPED reachout_restricted', async () => {
  mountPrisma();
  vi.mocked(isReachOutBlocked).mockResolvedValueOnce(true);
  waTest.setSendMessageOverride(async (_phone: string, _msg: string, opts?: { beforeSend?: () => Promise<boolean> }) => {
    if (opts?.beforeSend) {
      const go = await opts.beforeSend();
      assert.equal(go, false);
    }
    return { key: { id: 'blocked' } };
  });
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'reachout_restricted');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});

test('WhatsApp not ready throws before a terminal write', async () => {
  mountPrisma();
  waTest.setIsReady(false);
  try {
    await assert.rejects(() => queueTest.processReminderJob(fakeJob(initialPayload)), /WhatsApp not ready/);
    const terminal = statusUpdates.filter((u) =>
      ['SENT', 'FAILED', 'SKIPPED', 'EXPIRED'].includes(String(u.status)),
    );
    assert.equal(terminal.length, 0);
  } finally {
    waTest.setIsReady(true);
  }
});

test('active leave → SKIPPED on_leave', async () => {
  mountPrisma();
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.leaveRequest.findMany = async () => [{ id: 1 }];
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'on_leave');
});

test('already completed → SKIPPED already_completed', async () => {
  mountPrisma();
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderCompletion.findUnique = async () => ({ phone: PHONE });
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'already_completed');
});

test('null send result → FAILED and rethrows', async () => {
  mountPrisma();
  waTest.setSendMessageOverride(async () => null);
  await assert.rejects(() => queueTest.processReminderJob(fakeJob(initialPayload)), /WhatsApp send failed/);
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});

test('job without deliveryId still sends an initial', async () => {
  mountPrisma();
  let sends = 0;
  waTest.setSendMessageOverride(async () => {
    sends += 1;
    return { key: { id: 'wa-1' } };
  });
  const { deliveryId: _ignored, ...rest } = initialPayload;
  await queueTest.processReminderJob(fakeJob({ ...rest, maxFollowups: 0 } as ReminderJobPayload));
  assert.equal(sends, 1);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});

test('markDeliveryTerminalOnRetryExhaustion EXPIRED vs FAILED', async () => {
  mountPrisma();
  await markDeliveryTerminalOnRetryExhaustion('delivery-cov-1', Date.now() - 1, 'late');
  assert.equal(statusUpdates.at(-1)!.status, 'EXPIRED');
  await markDeliveryTerminalOnRetryExhaustion('delivery-cov-1', Date.now() + 60_000, 'still-open');
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  await markDeliveryTerminalOnRetryExhaustion('delivery-cov-1', undefined, 'no-sla');
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
});

test('pause and resume with no worker are no-ops', async () => {
  await pauseReminderWorker();
  await resumeReminderWorker();
});

test('send throw → FAILED then rethrows', async () => {
  mountPrisma();
  waTest.setSendMessageOverride(async () => {
    throw new Error('transport down');
  });
  await assert.rejects(() => queueTest.processReminderJob(fakeJob(initialPayload)), /transport down/);
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-1' } }));
});