import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
});

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';
import * as deliveryRepo from '../../src/repositories/reminder-delivery.repository';
import { closeRedis } from '../../src/infra/redis';
import type { Job } from 'bullmq';
import { closeReminderQueue, getReminderQueue, _test as queueTest, type ReminderJobPayload } from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { dispatchDueFollowups, recordDeliveryOutcome } from '../../src/modules/reminder-delivery';

const DATE = '2026-08-24';
const phones: string[] = [];
const sends: string[] = [];

function initialPayload(phone: string): ReminderJobPayload {
  return {
    kind: 'initial',
    phone,
    reminderId: 'absen_pagi',
    name: 'Outcome Test',
    maxFollowups: 3,
    date: DATE,
    expiresAtMs: Date.now() + 10 * 60_000,
  };
}

async function processJob(data: ReminderJobPayload): Promise<void> {
  await queueTest.processReminderJob({ id: `job-${data.phone}`, data } as unknown as Job<ReminderJobPayload>);
}

async function seedQueued(): Promise<{ phone: string; deliveryId: string }> {
  const phone = uniquePhone();
  phones.push(phone);
  const prisma = getPrisma();
  await userRepo.upsertUserRow(prisma, phone, 'Outcome Test', 'user');
  const { id } = await deliveryRepo.createQueued(prisma, {
    phone,
    date: DATE,
    reminderId: 'absen_pagi',
    kind: 'INITIAL',
    followupSeq: null,
    slotTime: '07:00',
  });
  return { phone, deliveryId: id };
}

describe('ReminderDelivery lifecycle: hasil pengiriman', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    // Stubbed transport: count sends, never reach WhatsApp.
    waTest.setSendMessageOverride(async (to: string) => {
      sends.push(to);
      return { key: { id: `wa-${sends.length}` } };
    });
  });

  afterEach(async () => {
    sends.length = 0;
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      for (let seq = 1; seq <= 3; seq += 1) await getReminderQueue().remove(`${phone}|${DATE}|absen_pagi|${seq}`);
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } }); // cascades deliveries
    }
  });

  afterAll(async () => {
    waTest.setSendMessageOverride(null);
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('menulis ke delivery berstatus final ditolak dan statusnya tidak berubah', async () => {
    const { deliveryId } = await seedQueued();

    assert.equal(await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'on_leave' }), true);
    assert.equal(await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: 'late retry' }), false);

    const row = await getPrisma().reminderDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    assert.equal(row.status, 'SKIPPED');
    assert.equal(row.skipReason, 'on_leave');
    assert.equal(row.lastError, null);
  });

  test('job yang menemukan delivery berstatus final tidak mengirim pesan', async () => {
    const { phone, deliveryId } = await seedQueued();
    await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: 'first attempt' });

    await processJob({ ...initialPayload(phone), deliveryId });

    assert.equal(sends.length, 0);
    const row = await getPrisma().reminderDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    assert.equal(row.status, 'FAILED');
    assert.equal(row.lastError, 'first attempt');
  });

  test('job melewati SLA berakhir EXPIRED tanpa dikirim', async () => {
    const { phone, deliveryId } = await seedQueued();

    await processJob({ ...initialPayload(phone), deliveryId, expiresAtMs: Date.now() - 60_000 });

    assert.equal(sends.length, 0);
    const row = await getPrisma().reminderDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    assert.equal(row.status, 'EXPIRED');
    assert.equal(row.skipReason, 'sla_expired');
  });

  test('urutan Follow-up memakai interval Fibonacci berurutan sampai batas tercapai', { timeout: 15_000 }, async () => {
    const { phone, deliveryId } = await seedQueued();
    const prisma = getPrisma();
    const minutesUntilNextRun = async () => {
      const state = await prisma.autoResendState.findFirst({ where: { phone } });
      // ceil: the module schedules from the current minute (seconds truncated).
      return state && { count: state.followupCount, nextRunAt: state.nextRunAt, minutes: Math.ceil((Date.parse(state.nextRunAt) - Date.now()) / 60_000) };
    };

    await processJob({ ...initialPayload(phone), deliveryId });
    const observed = [await minutesUntilNextRun()];

    for (let seq = 1; seq <= 3; seq += 1) {
      const due = observed.at(-1)!;
      await dispatchDueFollowups(new Date(Date.parse(due.nextRunAt) + 60_000).toISOString());
      const job = await getReminderQueue().getJob(`${phone}|${DATE}|absen_pagi|${seq}`);
      assert.ok(job, `job Follow-up ke-${seq} harus ada di antrean`);
      await processJob(job.data);
      observed.push(await minutesUntilNextRun());
    }

    assert.deepEqual(observed.slice(0, 3).map((o) => [o!.count, o!.minutes]), [[0, 5], [1, 8], [2, 13]]);
    assert.equal(observed[3], null, 'state Follow-up dihapus setelah batas (3) tercapai');
    assert.equal(sends.length, 4);
    const delivered = await prisma.reminderDelivery.findMany({ where: { phone }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(delivered.map((d) => [d.followupSeq, d.status]), [[null, 'SENT'], [1, 'SENT'], [2, 'SENT'], [3, 'SENT']]);
  });
});
