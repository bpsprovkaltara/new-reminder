import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import {
  countByDateAndSkipReason,
  countByReminderId,
  findStatus,
  listDeliveriesPaged,
  listRecentFailures,
  markFailedEnqueue,
  setBullJobId,
  transitionFromQueued,
} from '../../src/repositories/reminder-delivery.repository';

test('listDeliveriesPaged builds date, range, and equality filters', async () => {
  const seen: unknown[] = [];
  const prisma = {
    reminderDelivery: {
      findMany: async (input: unknown) => {
        seen.push(input);
        return [];
      },
    },
  } as PrismaClient;

  await listDeliveriesPaged(prisma, { date: '2026-01-01' }, { take: 10 });
  await listDeliveriesPaged(prisma, { dateFrom: '2026-01-01' }, { take: 10 });
  await listDeliveriesPaged(prisma, { dateTo: '2026-01-31' }, { take: 10 });
  await listDeliveriesPaged(
    prisma,
    { dateFrom: '2026-01-01', dateTo: '2026-01-31', reminderId: 'pagi', phone: '6281', status: 'SENT' },
    { take: 2, cursor: 'c1' },
  );

  const wheres = seen.map((s) => (s as { where: unknown }).where);
  assert.deepEqual(wheres[0], { date: '2026-01-01' });
  assert.deepEqual(wheres[1], { date: { gte: '2026-01-01' } });
  assert.deepEqual(wheres[2], { date: { lte: '2026-01-31' } });
  assert.deepEqual(wheres[3], {
    date: { gte: '2026-01-01', lte: '2026-01-31' },
    reminderId: 'pagi',
    phone: '6281',
    status: 'SENT',
  });
  assert.deepEqual((seen[3] as { cursor: { id: string }; skip: number }).cursor, { id: 'c1' });
});

test('listDeliveriesPaged pages when the extra row is present', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const prisma = {
    reminderDelivery: { findMany: async () => rows },
  } as PrismaClient;
  const page = await listDeliveriesPaged(prisma, {}, { take: 2 });
  assert.deepEqual(page.items.map((r) => r.id), ['a', 'b']);
  assert.equal(page.nextCursor, 'b');

  const short = {
    reminderDelivery: { findMany: async () => [{ id: 'a' }] },
  } as PrismaClient;
  const one = await listDeliveriesPaged(short, {}, { take: 2 });
  assert.equal(one.nextCursor, null);
  assert.equal(one.items.length, 1);
});

test('findStatus, markFailedEnqueue, setBullJobId, and counts', async () => {
  const prisma = {
    reminderDelivery: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === 'missing' ? null : { status: 'QUEUED' },
      update: async (input: unknown) => input,
      updateMany: async () => ({ count: 1 }),
      count: async (input: unknown) => {
        const where = (input as { where: Record<string, unknown> }).where;
        return where.skipReason ? 3 : 4;
      },
      groupBy: async () => [{ status: 'SENT', _count: { status: 2 } }],
      findMany: async () => [{ id: 'f1', status: 'FAILED' }],
    },
  } as PrismaClient;

  assert.equal(await findStatus(prisma, 'x'), 'QUEUED');
  assert.equal(await findStatus(prisma, 'missing'), null);
  await markFailedEnqueue(prisma, 'x', 'e'.repeat(5000));
  await setBullJobId(prisma, 'x', 'job-1');
  assert.equal(await transitionFromQueued(prisma, 'x', { status: 'SENT' }), true);
  assert.equal(await countByDateAndSkipReason(prisma, '2026-01-01', 'on_leave'), 3);
  assert.equal(await countByReminderId(prisma, 'pagi'), 4);
  const failures = await listRecentFailures(prisma, 5);
  assert.equal(failures[0]?.id, 'f1');
});
