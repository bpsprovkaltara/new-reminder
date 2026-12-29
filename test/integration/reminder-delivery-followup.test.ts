import { describe, test, beforeAll, afterAll, afterEach, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { isAdmin } from '../../src/db/database';
import * as userRepo from '../../src/repositories/user.repository';
import { closeRedis } from '../../src/infra/redis';
import { closeReminderQueue, getReminderQueue } from '../../src/queues/reminder-queue';
import { dispatchDueFollowups } from '../../src/modules/reminder-delivery';

const DATE = '2026-08-24';
const NOW = '2026-08-24T08:00:00.000Z';
const phones: string[] = [];

async function seedDueFollowup(): Promise<string> {
  const phone = uniquePhone();
  phones.push(phone);
  const prisma = getPrisma();
  await userRepo.upsertUserRow(prisma, phone, 'Follow-up Test', 'user');
  await prisma.autoResendState.create({
    data: {
      phone,
      date: DATE,
      reminderId: 'absen_pagi',
      followupCount: 0,
      maxFollowups: 3,
      nextRunAt: '2026-08-24T07:55:00.000Z',
      name: 'Follow-up Test',
      reminderTitle: 'Absen Pagi',
    },
  });
  return phone;
}

function keyFor(phone: string, seq = 1): string {
  return `${phone}|${DATE}|absen_pagi|${seq}`;
}

async function observe(phone: string) {
  const prisma = getPrisma();
  const deliveries = await prisma.reminderDelivery.findMany({ where: { phone } });
  const claim = await prisma.sentMessageLog.findUnique({ where: { idempotencyKey: keyFor(phone) } });
  const state = await prisma.autoResendState.findFirst({ where: { phone } });
  const job = await getReminderQueue().getJob(keyFor(phone));
  return { deliveries, claim, state, job };
}

describe('ReminderDelivery lifecycle: Follow-up dispatch', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await getReminderQueue().remove(keyFor(phone));
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } }); // cascades deliveries
    }
  });

  afterAll(async () => {
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('Follow-up jatuh tempo menghasilkan tepat satu row QUEUED dan satu job', async () => {
    const phone = await seedDueFollowup();

    await dispatchDueFollowups(NOW);

    const { deliveries, claim, job } = await observe(phone);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0]!.status, 'QUEUED');
    assert.equal(deliveries[0]!.kind, 'FOLLOWUP');
    assert.equal(deliveries[0]!.followupSeq, 1);
    assert.ok(claim, 'dispatch log harus mencatat klaim');
    assert.ok(job, 'job harus ada di antrean');
    assert.equal(job.data.kind, 'followup');
    assert.equal(job.data.deliveryId, deliveries[0]!.id);
  });

  test('user nonaktif tidak menerima Follow-up dan kehilangan hak admin bot', async () => {
    const phone = await seedDueFollowup();
    await userRepo.updateUserField(getPrisma(), phone, 'role', 'admin');
    assert.equal(await isAdmin(phone), true);
    await userRepo.updateUserField(getPrisma(), phone, 'isActive', false);
    assert.equal(await isAdmin(phone), false);

    await dispatchDueFollowups(NOW);

    const { deliveries, state, job } = await observe(phone);
    assert.deepEqual([deliveries.length, state, job], [0, null, undefined]);
  });

  test('enqueue gagal membatalkan claim dan row, lalu tick berikutnya berhasil', { timeout: 15_000 }, async () => {
    const phone = await seedDueFollowup();

    // Cut the queue's real Redis connection (no Prisma mock): queue.add rejects with
    // "Connection is closed". Queue.close() is not enough, BullMQ keeps passed-in clients.
    const client = await getReminderQueue().client;
    // disconnect() emits 'end', which drops the client from closeRedis() tracking: quit it here.
    onTestFinished(async () => {
      await getReminderQueue().remove(keyFor(phone));
      await closeReminderQueue();
      await client.quit();
    });
    client.disconnect();
    await dispatchDueFollowups(NOW);
    await client.connect();

    const failed = await observe(phone);
    assert.deepEqual(failed.deliveries.map((d) => d.status), ['FAILED'], 'row QUEUED harus dibatalkan jadi FAILED');
    assert.equal(failed.claim, null, 'klaim dispatch log harus dilepas');
    assert.equal(failed.state?.nextRunAt, '2026-08-24T07:55:00.000Z', 'claim nextRunAt harus dikembalikan');
    assert.equal(failed.job, undefined);

    await dispatchDueFollowups(NOW);

    const retried = await observe(phone);
    const queued = retried.deliveries.filter((d) => d.status === 'QUEUED');
    assert.equal(queued.length, 1);
    assert.equal(retried.job?.data.deliveryId, queued[0]!.id);
    assert.ok(retried.claim);
    assert.ok(retried.job);
  });

  test('tick ganda di menit yang sama tidak membuat dispatch ganda', async () => {
    const phone = await seedDueFollowup();

    await Promise.all([dispatchDueFollowups(NOW), dispatchDueFollowups(NOW)]);

    const { deliveries, job } = await observe(phone);
    assert.equal(deliveries.length, 1);
    assert.ok(job);
  });
});
