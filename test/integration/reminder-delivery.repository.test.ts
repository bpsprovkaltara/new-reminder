import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';
import * as deliveryRepo from '../../src/repositories/reminder-delivery.repository';

// DATABASE_URL points at this worktree's run DB (test/support/test-env.ts, integration setupFiles).
describe('ReminderDelivery repository integration', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });

  afterAll(async () => {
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
