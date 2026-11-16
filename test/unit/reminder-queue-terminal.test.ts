import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

// Audit B5: retry exhaustion past the SLA window must end EXPIRED (never sent
// late), while retries exhausted inside the window stay FAILED.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import { getPrisma } from '../../src/infra/prisma';
import { getReminderPreSendOutcome } from '../../src/queues/reminder-queue';

test('pre-send recheck expires a reminder whose SLA elapsed while waiting', () => {
  assert.deepEqual(getReminderPreSendOutcome(1_000, false, 1_001), { status: 'EXPIRED' });
});

test('pre-send recheck skips suppressed outreach and allows active unsuppressed reminders', () => {
  assert.deepEqual(getReminderPreSendOutcome(2_000, true, 1_000), {
    status: 'SKIPPED',
    reason: 'reachout_restricted',
  });
  assert.equal(getReminderPreSendOutcome(2_000, false, 1_000), undefined);
});


// Static import: the module graph (BullMQ, Prisma) loads at collection time, not inside the 5 s test timeout.
import { markDeliveryTerminalOnRetryExhaustion as terminalHelper } from '../../src/queues/reminder-queue';

type UpdateManyArgs = { where: { id: string; status: string }; data: Record<string, unknown> };

async function loadHelper() {
  return terminalHelper;
}

function mockUpdateMany(): { calls: UpdateManyArgs[] } {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const calls: UpdateManyArgs[] = [];
  prisma.reminderDelivery = {
    ...prisma.reminderDelivery,
    updateMany: async (args: UpdateManyArgs) => {
      calls.push(args);
      return { count: 1 };
    },
  };
  return { calls };
}

test('retry exhaustion di luar jendela SLA → EXPIRED dengan skipReason sla_expired', async () => {
  const markDeliveryTerminalOnRetryExhaustion = await loadHelper();
  const { calls } = mockUpdateMany();
  const pastSla = Date.now() - 60_000;

  await markDeliveryTerminalOnRetryExhaustion('delivery-1', pastSla, 'WhatsApp not ready');

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.data.status, 'EXPIRED');
  assert.equal(calls[0]!.data.skipReason, 'sla_expired');
});

test('retry exhaustion dalam jendela SLA → FAILED dengan pesan error', async () => {
  const markDeliveryTerminalOnRetryExhaustion = await loadHelper();
  const { calls } = mockUpdateMany();
  const futureSla = Date.now() + 60_000;

  await markDeliveryTerminalOnRetryExhaustion('delivery-2', futureSla, 'WhatsApp not ready');

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.data.status, 'FAILED');
  assert.equal(calls[0]!.data.lastError, 'WhatsApp not ready');
});

test('payload tanpa expiresAtMs → FAILED (perilaku lama dipertahankan)', async () => {
  const markDeliveryTerminalOnRetryExhaustion = await loadHelper();
  const { calls } = mockUpdateMany();

  await markDeliveryTerminalOnRetryExhaustion('delivery-3', undefined, 'boom');

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.data.status, 'FAILED');
});
