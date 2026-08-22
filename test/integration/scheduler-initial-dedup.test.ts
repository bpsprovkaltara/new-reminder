import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

// Audit B1a: initial reminder dispatch must be deduplicated through the
// SentMessageLog dispatch log (same key format as the BullMQ jobId), so a
// scheduler restart within the same minute cannot re-send a completed job,
// and a failed enqueue/create releases the claim for the next tick.
//
// All Prisma access is mocked (no database needed); the real Redis instance is
// only touched by BullMQ queue.add, which must be closed in after() or the
// test runner hangs on the open connection.
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);

import { getPrisma } from '../../src/infra/prisma';
import { closeReminderQueue } from '../../src/queues/reminder-queue';
import { closeRedis } from '../../src/infra/redis';
import { sendReminder } from '../../src/modules/scheduler';

type ReminderDef = Parameters<typeof sendReminder>[1];

const reminder = {
  id: 'absen_pagi',
  title: 'Absen Pagi',
  messageTemplate: 'Hai',
  days: '[1,2,3,4,5]',
  time: '07:00',
  target: 'all_active',
} as unknown as ReminderDef;

function mockDispatchLog(prisma: Record<string, any>, claimedKeys: Set<string>) {
  prisma.sentMessageLog.createMany = async ({ data }: { data: Array<{ idempotencyKey: string }> }) => {
    const key = data[0]!.idempotencyKey;
    if (claimedKeys.has(key)) return { count: 0 };
    claimedKeys.add(key);
    return { count: 1 };
  };
  prisma.sentMessageLog.deleteMany = async ({ where }: { where: { idempotencyKey: string } }) => {
    claimedKeys.delete(where.idempotencyKey);
    return { count: 1 };
  };
}

before(() => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  // Default-safe mocks; individual tests override what they need.
  prisma.reminderDelivery.create = async () => ({ id: 'delivery-default' });
});

after(async () => {
  await closeReminderQueue();
  await closeRedis();
});

test('sendReminder kedua kali dengan kunci sama hanya membuat satu delivery', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const claimedKeys = new Set<string>();
  let createdCount = 0;

  mockDispatchLog(prisma, claimedKeys);
  prisma.reminderDelivery.create = async () => {
    createdCount += 1;
    return { id: `delivery-${createdCount}` };
  };

  const first = await sendReminder('628111000222', reminder, 'Budi', 2, { date: '2026-08-22', slotTime: '07:00' });
  assert.equal(first, true);

  const second = await sendReminder('628111000222', reminder, 'Budi', 2, { date: '2026-08-22', slotTime: '07:00' });
  assert.equal(second, false, 'dispatch log harus menolak pengiriman kedua');
  assert.equal(createdCount, 1, 'delivery tidak boleh dibuat dua kali');
});

test('dispatch key mengikuti format jobId BullMQ (initial|safePhone|reminderId|date)', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const claimedKeys: string[] = [];
  const claimedSet = new Set<string>();

  mockDispatchLog(prisma, claimedSet);
  prisma.sentMessageLog.createMany = async ({ data }: { data: Array<{ idempotencyKey: string }> }) => {
    claimedKeys.push(data[0]!.idempotencyKey);
    claimedSet.add(data[0]!.idempotencyKey);
    return { count: 1 };
  };
  prisma.reminderDelivery.create = async () => ({ id: 'delivery-key' });

  await sendReminder('6281:111:0002', reminder, 'Budi', 1, { date: '2026-08-22', slotTime: '07:00' });

  assert.deepEqual(claimedKeys, ['initial|6281_111_0002|absen_pagi|2026-08-22']);
});

test('kegagalan create me-release klaim dispatch log', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const claimedKeys = new Set<string>();
  const releasedKeys: string[] = [];

  mockDispatchLog(prisma, claimedKeys);
  prisma.sentMessageLog.deleteMany = async ({ where }: { where: { idempotencyKey: string } }) => {
    releasedKeys.push(where.idempotencyKey);
    claimedKeys.delete(where.idempotencyKey);
    return { count: 1 };
  };
  // Create throws BEFORE a delivery row exists, so nothing may be marked FAILED.
  prisma.reminderDelivery.create = async () => {
    throw new Error('db write failed');
  };

  const result = await sendReminder('628111000444', reminder, 'Budi', 2, { date: '2026-08-22', slotTime: '07:00' });

  assert.equal(result, false);
  assert.deepEqual(releasedKeys, ['initial|628111000444|absen_pagi|2026-08-22'], 'klaim harus di-release');
});
