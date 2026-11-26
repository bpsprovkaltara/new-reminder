import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import {
  deleteDefinition,
  findCompletion,
  findDefinitionById,
  getAttendanceToday,
  listDefinitions,
  mapReminderDefinition,
  reminderIdFromType,
  setDefinitionActive,
  upsertDefinition,
} from '../../src/repositories/reminder.repository';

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

test('mapReminderDefinition stringifies array days and defaults teamId', () => {
  const mapped = mapReminderDefinition({
    id: 'r1',
    title: 'T',
    time: '08:00',
    days: [1, 2],
    messageTemplate: 'hi',
    target: 'all_active',
    maxFollowups: 1,
    isActive: true,
  });
  assert.equal(mapped.days, '[1,2]');
  assert.equal(mapped.teamId, null);
});

test('mapReminderDefinition keeps string days', () => {
  const mapped = mapReminderDefinition({
    id: 'r1',
    title: 'T',
    time: '08:00',
    days: '[0,6]',
    messageTemplate: 'hi',
    target: 'custom',
    teamId: 't1',
    maxFollowups: 2,
    isActive: false,
  });
  assert.equal(mapped.days, '[0,6]');
  assert.equal(mapped.teamId, 't1');
});

test('listDefinitions omits inactive unless asked', async () => {
  const filters: unknown[] = [];
  const prisma = {
    reminderDefinition: {
      findMany: async (input: { where?: unknown }) => {
        filters.push(input.where);
        return [];
      },
    },
  } as PrismaClient;
  await listDefinitions(prisma, false);
  await listDefinitions(prisma, true);
  assert.deepEqual(filters, [{ isActive: true }, undefined]);
});

test('findDefinitionById returns null when missing', async () => {
  const prisma = {
    reminderDefinition: { findUnique: async () => null },
  } as PrismaClient;
  assert.equal(await findDefinitionById(prisma, 'x'), null);
});

test('upsertDefinition falls back to default days when JSON is invalid and clears teamId unless target is team', async () => {
  const writes: unknown[] = [];
  const prisma = {
    reminderDefinition: {
      upsert: async (input: unknown) => {
        writes.push(input);
      },
    },
  } as PrismaClient;
  await upsertDefinition(prisma, {
    id: 'r1',
    title: 'T',
    time: '08:00',
    days: 'not-json',
    messageTemplate: 'hi',
    target: 'all_active',
    teamId: 't1',
    maxFollowups: 1,
    isActive: true,
  });
  const first = writes[0] as { create: { days: unknown; teamId: unknown } };
  assert.deepEqual(first.create.days, [1, 2, 3, 4, 5]);
  assert.equal(first.create.teamId, null);

  await upsertDefinition(prisma, {
    id: 'r2',
    title: 'T',
    time: '08:00',
    days: '[6]',
    messageTemplate: 'hi',
    target: 'team',
    teamId: 't2',
    maxFollowups: 1,
    isActive: true,
  });
  const second = writes[1] as { create: { days: unknown; teamId: unknown } };
  assert.deepEqual(second.create.days, [6]);
  assert.equal(second.create.teamId, 't2');
});

test('setDefinitionActive reports whether a row was updated', async () => {
  const prisma = {
    reminderDefinition: {
      updateMany: async () => ({ count: 1 }),
    },
  } as PrismaClient;
  assert.equal(await setDefinitionActive(prisma, 'r1', false), true);
  const none = {
    reminderDefinition: {
      updateMany: async () => ({ count: 0 }),
    },
  } as PrismaClient;
  assert.equal(await setDefinitionActive(none, 'r1', true), false);
});

test('findCompletion returns the modern row, then a pagi/sore legacy attendance log', async () => {
  const modern = {
    reminderCompletion: {
      findUnique: async () => ({
        phone: '6281',
        date: '2026-01-01',
        reminderId: 'custom',
        confirmedAt: '07:00',
        method: 'manual',
      }),
    },
    attendanceLog: { findUnique: async () => null },
  } as PrismaClient;
  const modernRow = await findCompletion(modern, '6281', 'custom', '2026-01-01');
  assert.equal(modernRow?.reminderId, 'custom');

  const seen: unknown[] = [];
  const legacy = {
    reminderCompletion: { findUnique: async () => null },
    attendanceLog: {
      findUnique: async (input: unknown) => {
        seen.push(input);
        return {
          phone: '6281',
          date: '2026-01-01',
          type: 'pagi',
          confirmedAt: '07:10',
          method: 'auto',
        };
      },
    },
  } as PrismaClient;
  const pagi = await findCompletion(legacy, '6281', 'absen_pagi', '2026-01-01');
  assert.equal(pagi?.method, 'auto');
  assert.equal(
    (seen[0] as { where: { phone_date_type: { type: string } } }).where.phone_date_type.type,
    'pagi',
  );

  const soreSeen: unknown[] = [];
  const sorePrisma = {
    reminderCompletion: { findUnique: async () => null },
    attendanceLog: {
      findUnique: async (input: unknown) => {
        soreSeen.push(input);
        return null;
      },
    },
  } as PrismaClient;
  assert.equal(await findCompletion(sorePrisma, '6281', 'absen_sore', '2026-01-01'), null);
  assert.equal(
    (soreSeen[0] as { where: { phone_date_type: { type: string } } }).where.phone_date_type.type,
    'sore',
  );
});

test('reminderIdFromType and getAttendanceToday map pagi/sore and miss', async () => {
  assert.equal(reminderIdFromType('pagi'), 'absen_pagi');
  assert.equal(reminderIdFromType('sore'), 'absen_sore');
  assert.equal(reminderIdFromType('custom'), 'custom');

  const prisma = {
    reminderCompletion: { findUnique: async () => null },
    attendanceLog: { findUnique: async () => null },
  } as PrismaClient;
  assert.equal(await getAttendanceToday(prisma, '6281', 'pagi', '2026-01-01'), null);

  const hit = {
    reminderCompletion: {
      findUnique: async () => ({
        phone: '6281',
        date: '2026-01-01',
        reminderId: 'absen_pagi',
        confirmedAt: '07:00',
        method: 'manual',
      }),
    },
    attendanceLog: { findUnique: async () => null },
  } as PrismaClient;
  const row = await getAttendanceToday(hit, '6281', 'pagi', '2026-01-01');
  assert.equal(row?.type, 'pagi');
});
