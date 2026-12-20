import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import { getPrisma } from '../../src/infra/prisma';
import { configure } from '../../src/config/time';
import { _test as scheduler } from '../../src/modules/scheduler';

test('dispatchRemindersForMinute: idle minute (no active definitions at HH:MM) performs zero user/holiday queries', async () => {
  const prisma = getPrisma() as unknown as Record<string, unknown> & {
    holiday: { count: (args: unknown) => Promise<number> };
    user: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  let holidayCalled = false;
  let userFindCalled = false;

  prisma.holiday.count = async () => {
    holidayCalled = true;
    return 0;
  };
  prisma.user.findMany = async () => {
    userFindCalled = true;
    return [];
  };
  prisma.reminderDefinition.findMany = async () => [];

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(holidayCalled, false, 'idle minute must not query holidays');
  assert.equal(userFindCalled, false, 'idle minute must perform zero user scans');
});

test('dispatchRemindersForMinute: holiday skips respectHolidays=true definitions before querying users', async () => {
  configure({ date: '2026-08-25', day: '2', time: '07:25' });
  const prisma = getPrisma() as unknown as Record<string, unknown> & {
    holiday: { count: (args: unknown) => Promise<number> };
    user: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  let userFindCalled = false;

  prisma.holiday.count = async () => 1;
  prisma.user.findMany = async () => {
    userFindCalled = true;
    return [];
  };
  prisma.reminderDefinition.findMany = async () => [
    {
      id: 'r_hol',
      title: 'Rutin',
      time: '07:25',
      days: [2],
      messageTemplate: 'Hi',
      target: 'all_active',
      maxFollowups: 1,
      respectHolidays: true,
      isActive: true,
    },
  ];

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(userFindCalled, false, 'holiday with only respectHolidays=true definitions must skip user scan');
});

test('dispatchRemindersForMinute: due definition on non-holiday proceeds to batch-query users', async () => {
  configure({ date: '2026-08-25', day: '2', time: '07:25' });
  const prisma = getPrisma() as unknown as Record<string, unknown> & {
    holiday: { count: (args: unknown) => Promise<number> };
    user: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
    leaveRequest: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderCompletion: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  let userFindCalled = false;

  prisma.holiday.count = async () => 0;
  prisma.user.findMany = async () => {
    userFindCalled = true;
    return [];
  };
  prisma.leaveRequest.findMany = async () => [];
  prisma.reminderCompletion.findMany = async () => [];
  prisma.reminderDefinition.findMany = async () => [
    {
      id: 'r_due',
      title: 'Rutin',
      time: '07:25',
      days: [2],
      messageTemplate: 'Hi',
      target: 'all_active',
      maxFollowups: 1,
      respectHolidays: true,
      isActive: true,
    },
  ];

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(userFindCalled, true, 'due definition on non-holiday must batch-query verified users');
});
