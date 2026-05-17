import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { deleteDefinition } from '../../src/repositories/reminder.repository';

test('deleteDefinition removes runtime state before deleting reminder definition', async () => {
  const operations: unknown[] = [];
  const prisma = {
    reminderDefinition: {
      findUnique: async (input: unknown) => {
        operations.push(['findUnique', input]);
        return { id: 'daily_check' };
      },
      delete: (input: unknown) => {
        operations.push(['deleteDefinition', input]);
        return { kind: 'deleteDefinition', input };
      },
    },
    pendingReminderContext: {
      deleteMany: (input: unknown) => {
        operations.push(['deletePending', input]);
        return { kind: 'deletePending', input };
      },
    },
    autoResendState: {
      deleteMany: (input: unknown) => {
        operations.push(['deleteAutoResend', input]);
        return { kind: 'deleteAutoResend', input };
      },
    },
    $transaction: async (items: unknown[]) => {
      operations.push(['transaction', items]);
    },
  } as PrismaClient;

  const deleted = await deleteDefinition(prisma, 'daily_check');

  assert.equal(deleted, true);
  assert.deepEqual(operations.slice(0, 4), [
    ['findUnique', { where: { id: 'daily_check' }, select: { id: true } }],
    ['deletePending', { where: { reminderId: 'daily_check' } }],
    ['deleteAutoResend', { where: { reminderId: 'daily_check' } }],
    ['deleteDefinition', { where: { id: 'daily_check' } }],
  ]);
  assert.equal((operations[4] as unknown[])[0], 'transaction');
});

test('deleteDefinition returns false when reminder definition does not exist', async () => {
  let transactionCalled = false;
  const prisma = {
    reminderDefinition: {
      findUnique: async () => null,
    },
    $transaction: async () => {
      transactionCalled = true;
    },
  } as PrismaClient;

  const deleted = await deleteDefinition(prisma, 'missing');

  assert.equal(deleted, false);
  assert.equal(transactionCalled, false);
});
