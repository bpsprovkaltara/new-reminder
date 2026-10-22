import { describe, before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';
import * as deliveryRepo from '../../src/repositories/reminder-delivery.repository';

const dbUrl = process.env.DATABASE_URL_TEST?.trim()
  || (process.env.RUN_INTEGRATION_TESTS === '1' ? process.env.DATABASE_URL?.trim() : undefined);
const run = Boolean(dbUrl);

if (run && dbUrl && !process.env.DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = dbUrl;
}

(run ? describe : describe.skip)('ReminderDelivery repository integration', () => {
  before(async () => {
    await getPrisma().$connect();
  });

  after(async () => {
    await disconnectPrisma();
  });

  test('createQueued and transitionFromQueued', async () => {
    const prisma = getPrisma();
    const phone = `62898${Date.now()}`;
    await userRepo.upsertUserRow(prisma, phone, 'Delivery Test', 'user');

    const { id } = await deliveryRepo.createQueued(prisma, {
      phone,
      date: '2026-04-30',
      reminderId: 'absen_pagi',
      kind: 'INITIAL',
      followupSeq: null,
      slotTime: '07:25',
    });

    const row = await prisma.reminderDelivery.findUnique({ where: { id } });
    assert.ok(row);
    assert.equal(row?.status, 'QUEUED');

    assert.equal(await deliveryRepo.transitionFromQueued(prisma, id, { status: 'FAILED', lastError: 'test failure' }), true);
    assert.equal(await deliveryRepo.transitionFromQueued(prisma, id, { status: 'SENT' }), false, 'final status is locked');
    const updated = await prisma.reminderDelivery.findUnique({ where: { id } });
    assert.equal(updated?.status, 'FAILED');
    assert.ok(updated?.lastError?.includes('test failure'));

    await prisma.reminderDelivery.delete({ where: { id } });
    await prisma.user.delete({ where: { phone } });
  });
});
