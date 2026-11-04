import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import { getPrisma } from '../../src/infra/prisma';
import { _test as scheduler } from '../../src/modules/scheduler';

test('dispatchRemindersForMinute: hari libur nasional → short-circuit, abaikan hari_kerja user', async () => {
  const prisma = getPrisma() as unknown as Record<string, unknown> & {
    holiday: { count: (args: unknown) => Promise<number> };
    user: { findMany: (args: unknown) => Promise<unknown[]>; count: () => Promise<number> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  let userFindCalled = false;
  let defFindCalled = false;

  prisma.holiday.count = async () => 1;
  prisma.user.findMany = async () => {
    userFindCalled = true;
    return [];
  };
  prisma.reminderDefinition.findMany = async () => {
    defFindCalled = true;
    return [];
  };

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(userFindCalled, false, 'short-circuit harus terjadi sebelum baca users');
  assert.equal(defFindCalled, false, 'short-circuit harus terjadi sebelum baca reminder definitions');
});

test('dispatchRemindersForMinute: bukan libur → lanjut baca users', async () => {
  const prisma = getPrisma() as unknown as Record<string, unknown> & {
    holiday: { count: (args: unknown) => Promise<number> };
    user: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  let userFindCalled = false;

  prisma.holiday.count = async () => 0;
  prisma.user.findMany = async () => {
    userFindCalled = true;
    return [];
  };
  prisma.reminderDefinition.findMany = async () => [];

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(userFindCalled, true, 'tanpa libur, scheduler harus baca users');
});
