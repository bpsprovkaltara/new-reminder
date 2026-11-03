import { describe, test, beforeAll, afterAll, afterEach, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';
import { closeRedis } from '../../src/infra/redis';
import type { Job } from 'bullmq';
import { closeReminderQueue, getReminderQueue, _test as queueTest, type ReminderJobPayload } from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { dispatchDueFollowups, dispatchInitial, recordDeliveryOutcome } from '../../src/modules/reminder-delivery';

// Far from other suites' dates: integration files share one test database.
const DATE = '2026-03-02';
const phones: string[] = [];

async function seedUser(): Promise<string> {
  const phone = uniquePhone();
  phones.push(phone);
  await userRepo.upsertUserRow(getPrisma(), phone, 'Initial Test', 'user');
  return phone;
}

function scheduled(phone: string) {
  return {
    mode: 'scheduled' as const,
    phone,
    reminderId: 'absen_pagi',
    name: 'Initial Test',
    maxFollowups: 2,
    date: DATE,
    slotTime: '07:00',
  };
}

function jobIdFor(phone: string): string {
  return `initial|${phone}|absen_pagi|${DATE}`;
}

async function observe(phone: string) {
  const prisma = getPrisma();
  return {
    deliveries: await prisma.reminderDelivery.findMany({ where: { phone }, orderBy: { createdAt: 'asc' } }),
    claim: await prisma.sentMessageLog.findUnique({ where: { idempotencyKey: jobIdFor(phone) } }),
    job: await getReminderQueue().getJob(jobIdFor(phone)),
  };
}

describe('ReminderDelivery lifecycle: dispatch reminder awal terjadwal', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await getReminderQueue().remove(jobIdFor(phone));
      for (const job of await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])) {
        if (job.data.phone === phone) await job.remove();
      }
      await prisma.sentMessageLog.deleteMany({
        where: { OR: [{ idempotencyKey: jobIdFor(phone) }, { idempotencyKey: { startsWith: `${phone}|` } }] },
      });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } }); // cascades deliveries
    }
  });

  afterAll(async () => {
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('tick berulang di slot yang sama hanya menghasilkan satu delivery dan satu job', async () => {
    const phone = await seedUser();

    assert.ok(await dispatchInitial(scheduled(phone)));
    assert.equal(await dispatchInitial(scheduled(phone)), null);

    const { deliveries, claim, job } = await observe(phone);
    assert.deepEqual(deliveries.map((d) => [d.kind, d.status, d.slotTime]), [['INITIAL', 'QUEUED', '07:00']]);
    assert.ok(claim);
    assert.equal(job?.data.deliveryId, deliveries[0]!.id);
  });

  test('scheduler restart setelah job selesai dan dihapus BullMQ tidak mengirim ulang', async () => {
    const phone = await seedUser();
    await dispatchInitial(scheduled(phone));
    await getReminderQueue().remove(jobIdFor(phone)); // completed job removed by BullMQ

    assert.equal(await dispatchInitial(scheduled(phone)), null);

    const { deliveries, job } = await observe(phone);
    assert.equal(deliveries.length, 1);
    assert.equal(job, undefined);
  });

  test('enqueue gagal membatalkan claim dan row, lalu tick berikutnya berhasil', { timeout: 15_000 }, async () => {
    const phone = await seedUser();
    // Cut the queue's real Redis connection, as in the Follow-up rollback test.
    const client = await getReminderQueue().client;
    onTestFinished(async () => {
      await getReminderQueue().remove(jobIdFor(phone));
      await closeReminderQueue();
      await client.quit();
    });
    client.disconnect();
    assert.equal(await dispatchInitial(scheduled(phone)), null);
    await client.connect();

    const failed = await observe(phone);
    assert.deepEqual(failed.deliveries.map((d) => d.status), ['FAILED']);
    assert.equal(failed.claim, null, 'klaim dispatch log harus dilepas');
    assert.equal(failed.job, undefined);

    assert.ok(await dispatchInitial(scheduled(phone)));

    const retried = await observe(phone);
    assert.deepEqual(retried.deliveries.map((d) => d.status), ['FAILED', 'QUEUED']);
    assert.equal(retried.job?.data.deliveryId, retried.deliveries[1]!.id);
  });

  test('dedup key dan jobId memakai nomor dengan ":" diganti "_"', async () => {
    const phone = `${await seedUser()}:12`;
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Initial Test', 'user');
    const safeKey = jobIdFor(phone.replace(/:/g, '_'));
    phones.push(phone.replace(/:/g, '_')); // cleanup removes the job/claim under the safe key

    await dispatchInitial(scheduled(phone));

    assert.ok(await getPrisma().sentMessageLog.findUnique({ where: { idempotencyKey: safeKey } }));
    assert.ok(await getReminderQueue().getJob(safeKey));
  });

  test('test ad-hoc sebelum jam slot tidak memblokir reminder terjadwal hari itu', async () => {
    const phone = await seedUser();
    const adhoc = { mode: 'adhoc' as const, phone, reminderId: 'absen_pagi', name: 'Initial Test', maxFollowups: 2, date: DATE };

    const firstTest = await dispatchInitial(adhoc);
    const secondTest = await dispatchInitial(adhoc);
    const real = await dispatchInitial(scheduled(phone));

    assert.ok(firstTest && secondTest && real, 'tiap dispatch menghasilkan delivery');
    const { deliveries, job } = await observe(phone);
    assert.deepEqual(
      deliveries.map((d) => [d.status, d.slotTime]),
      [['QUEUED', 'test'], ['QUEUED', 'test'], ['QUEUED', '07:00']],
    );
    assert.equal(job?.data.deliveryId, real, 'jobId terjadwal tetap milik reminder sungguhan');
    for (const id of [firstTest, secondTest]) {
      const [testJob] = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter((j) => j.data.deliveryId === id);
      assert.ok(testJob, 'job test punya jobId unik sendiri');
      await testJob.remove();
    }
  });

  test('unique index tetap memblokir duplikat bila klaim dispatch log hilang', async () => {
    const phone = await seedUser();
    await dispatchInitial(scheduled(phone));
    await getReminderQueue().remove(jobIdFor(phone));
    await getPrisma().sentMessageLog.delete({ where: { idempotencyKey: jobIdFor(phone) } });

    assert.equal(await dispatchInitial(scheduled(phone)), null, 'P2002 = duplikat, bukan error');

    const { deliveries, job } = await observe(phone);
    assert.deepEqual(deliveries.map((d) => d.status), ['QUEUED']);
    assert.equal(job, undefined);
  });

  test('Follow-up reminder terjadwal tetap jalan setelah test ad-hoc terkirim lebih dulu', async () => {
    const phone = await seedUser();
    const followup = { phone, date: DATE, reminderId: 'absen_pagi', maxFollowups: 2, name: 'Initial Test', reminderTitle: 'Absen Pagi' };
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const followupRows = async () =>
      (await getPrisma().reminderDelivery.findMany({ where: { phone, kind: 'FOLLOWUP' } })).length;

    // 06:00 test send, its own Follow-up window passes before the real slot.
    const testId = await dispatchInitial({ mode: 'adhoc', phone, reminderId: 'absen_pagi', name: 'Initial Test', maxFollowups: 2, date: DATE });
    const [testJob] = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter((j) => j.data.deliveryId === testId);
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-test' } })); // never reach WhatsApp
    onTestFinished(() => waTest.setSendMessageOverride(null));
    await queueTest.processReminderJob(testJob as Job<ReminderJobPayload>);
    assert.equal((await getPrisma().reminderDelivery.findUnique({ where: { id: testId! } }))?.status, 'SENT');
    await dispatchDueFollowups(later(6));
    const afterTest = await followupRows();

    // 07:00 real reminder is sent; its first Follow-up is due 5 minutes later.
    const realId = await dispatchInitial(scheduled(phone));
    await recordDeliveryOutcome(realId!, { status: 'SENT', followup: { ...followup, sentCount: 0 } });
    await dispatchDueFollowups(later(6));

    assert.equal(await followupRows(), afterTest + 1, 'Follow-up pertama reminder sungguhan harus di-dispatch');
  });
});
