import { test, beforeAll, afterAll, beforeEach, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.THROTTLE_PROFILE = 'trusted';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
  process.env.FAILURE_ALERT_COOLDOWN_MS = '60000';
});

import type { Job } from 'bullmq';
import * as db from '../../src/db/database';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import {
  _test as queueTest,
  closeReminderQueue,
  enqueueFollowupReminder,
  enqueueInitialReminder,
  getReminderQueue,
  markDeliveryTerminalOnRetryExhaustion,
  pauseReminderWorker,
  resumeReminderWorker,
  startReminderWorker,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';

const PHONE = '628120000044';
const DATE = '2026-09-10';
const FUTURE = Date.now() + 600_000;

function fakeJob(data: ReminderJobPayload): Job<ReminderJobPayload> {
  return { id: 'deep-rem-1', data } as unknown as Job<ReminderJobPayload>;
}

const initialPayload: ReminderJobPayload = {
  kind: 'initial',
  phone: PHONE,
  reminderId: 'absen_pagi',
  name: 'Deep',
  maxFollowups: 2,
  date: DATE,
  expiresAtMs: FUTURE,
  deliveryId: 'delivery-deep-1',
};

let statusUpdates: Array<Record<string, unknown>> = [];

function mountDeliveryPrisma(finalStatus: string | null = 'QUEUED') {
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
    findUnique: async () => ({
      id: 'bot_default',
      name: 'Bot Utama',
      sessionId: 'default',
      phone: '6280000000001',
      status: 'active',
    }),
  };
  const pagiDef = {
    id: 'absen_pagi',
    title: 'Absen',
    messageTemplate: 'Hai {name}',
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

beforeAll(async () => {
  await db.connect();
  waTest.setIsReady(true);
  mountDeliveryPrisma();
});

beforeEach(async () => {
  await closeReminderQueue().catch(() => {});
  mountDeliveryPrisma();
  waTest.setIsReady(true);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-deep-rem' } }));
});

afterAll(async () => {
  waTest.setSendMessageOverride(null);
  await closeReminderQueue();
  await closeRedis();
  await db.close();
});

test('WhatsApp not ready → throw tanpa terminal status', async () => {
  waTest.setIsReady(false);
  try {
    await assert.rejects(() => queueTest.processReminderJob(fakeJob(initialPayload)), /WhatsApp not ready/);
    const terminal = statusUpdates.filter((u) => ['SENT', 'FAILED', 'EXPIRED', 'SKIPPED'].includes(String(u.status)));
    assert.equal(terminal.length, 0);
  } finally {
    waTest.setIsReady(true);
  }
});

test('null send result → FAILED', async () => {
  waTest.setSendMessageOverride(async () => null);
  await assert.rejects(() => queueTest.processReminderJob(fakeJob(initialPayload)), /WhatsApp send failed/);
  assert.equal(statusUpdates.at(-1)!.status, 'FAILED');
});

test('bullJobId update failure tidak menggagalkan kirim', async () => {
  const spy = vi.spyOn(db, 'setReminderDeliveryBullJobId').mockRejectedValue(new Error('bullJobId write failed'));
  onTestFinished(() => spy.mockRestore());
  let sends = 0;
  waTest.setSendMessageOverride(async () => {
    sends += 1;
    return { key: { id: 'wa-1' } };
  });
  mountDeliveryPrisma();
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(sends, 1);
  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
});

test('worker failed handler → terminal EXPIRED setelah SLA', async () => {
  mountDeliveryPrisma();
  const worker = startReminderWorker();
  onTestFinished(async () => {
    await worker.close();
  });
  const deliveryId = `delivery-exp-${Date.now()}`;
  await markDeliveryTerminalOnRetryExhaustion(deliveryId, Date.now() - 1, 'WhatsApp not ready');
  assert.equal(statusUpdates.at(-1)!.status, 'EXPIRED');
});

test('worker failed event menulis EXPIRED saat SLA lewat', async () => {
  mountDeliveryPrisma();
  const worker = startReminderWorker();
  worker.emit(
    'failed',
    {
      id: 'term-deep',
      data: { ...initialPayload, expiresAtMs: Date.now() - 1 },
    } as Job<ReminderJobPayload>,
    new Error('boom'),
  );
  await vi.waitFor(
    () => (statusUpdates.some((u) => u.status === 'EXPIRED') ? statusUpdates : null),
    { timeout: 3000, interval: 50 },
  );
  assert.equal(statusUpdates.at(-1)!.status, 'EXPIRED');
});

// Worker.emit tidak memicu listener 'failed' BullMQ untuk notifyAdmin di Vitest+Bun.
test.todo('notifyAdminDeliveryFailure: alert admin setelah job gagal (perlu E2E worker nyata)');

test('enqueueInitialReminder dan enqueueFollowupReminder menempatkan job', async () => {
  await enqueueInitialReminder({
    phone: PHONE,
    reminderId: 'absen_pagi',
    name: 'Deep',
    maxFollowups: 2,
    date: DATE,
    deliveryId: `d-${Date.now()}`,
    adhoc: true,
  });
  const q = getReminderQueue();
  const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
  assert.ok(
    jobs.some((j) => j.data.phone === PHONE && j.data.kind === 'initial'),
    `initial job harus ada, saw ${jobs.length} jobs`,
  );

  await enqueueFollowupReminder({
    phone: PHONE,
    reminderId: 'absen_pagi',
    date: DATE,
    idempotencyKey: `fu|${PHONE}|${DATE}|absen_pagi|1`,
    message: 'follow',
    maxFollowups: 2,
    name: 'Deep',
    reminderTitle: 'Absen',
    prevFollowupCount: 0,
    deliveryId: `d-fu-${Date.now()}`,
  });
  const jobs2 = await q.getJobs(['waiting', 'delayed', 'prioritized']);
  const followupJob = await q.getJob(`fu|${PHONE}|${DATE}|absen_pagi|1`.replace(/:/g, '_'));
  assert.ok(
    jobs2.some((j) => j.data.kind === 'followup') || followupJob,
    'followup job harus ada',
  );
});

test('pause dan resume reminder worker', async () => {
  await closeReminderQueue().catch(() => {});
  startReminderWorker();
  await pauseReminderWorker();
  await resumeReminderWorker();
});

test('definisi reminder hilang → SKIPPED reminder_missing', async () => {
  mountDeliveryPrisma();
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderDefinition.findMany = async () => [];
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'reminder_missing');
});

test('sudah selesai (completion) dijalankan lewat queue mock prisma', async () => {
  mountDeliveryPrisma();
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderCompletion.findUnique = async () => ({ phone: PHONE, date: DATE, reminderId: 'absen_pagi' });
  await queueTest.processReminderJob(fakeJob(initialPayload));
  assert.equal(statusUpdates.at(-1)!.status, 'SKIPPED');
  assert.equal(statusUpdates.at(-1)!.skipReason, 'already_completed');
});