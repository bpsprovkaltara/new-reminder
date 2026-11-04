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

type AnyPrisma = Record<string, unknown> & {
  holiday: { count: (args: unknown) => Promise<number> };
  user: { findMany: (args: unknown) => Promise<unknown[]> };
  reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
  teamMember: { findMany: (args: unknown) => Promise<unknown[]> };
};

function setupBaseStubs(prisma: AnyPrisma, definitions: unknown[], opts: { day?: number } = {}) {
  // weekday is computed from system time; ensure users' hari_kerja covers all days
  prisma.holiday.count = async () => 0;
  prisma.user.findMany = async () => [
    { phone: '62800', name: 'Alice', is_active: true, isActive: true, hari_kerja: '[0,1,2,3,4,5,6]', hariKerja: [0, 1, 2, 3, 4, 5, 6] },
  ];
  prisma.reminderDefinition.findMany = async () => definitions;
}

test('dispatchRemindersForMinute: target=team → query teamMember by team_id', async () => {
  const prisma = getPrisma() as unknown as AnyPrisma;
  setupBaseStubs(prisma, [
    {
      id: 'r1', title: 'Tim A reminder', time: '07:25',
      days: [0, 1, 2, 3, 4, 5, 6],
      messageTemplate: 'Halo {name}', target: 'team', teamId: 'tim-a',
      maxFollowups: 1, isActive: true,
    },
  ]);

  let capturedTeamId: string | undefined;
  prisma.teamMember.findMany = async (args: unknown) => {
    const a = args as { where?: { teamId?: string } };
    capturedTeamId = a.where?.teamId;
    return []; // empty → no enqueue, avoid BullMQ
  };

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(capturedTeamId, 'tim-a', 'teamMember.findMany harus dipanggil dengan teamId reminder');
});

test('dispatchRemindersForMinute: target=team tanpa teamId → tidak query teamMember', async () => {
  const prisma = getPrisma() as unknown as AnyPrisma;
  setupBaseStubs(prisma, [
    {
      id: 'r-broken', title: 'No team', time: '07:25',
      days: [0, 1, 2, 3, 4, 5, 6],
      messageTemplate: 'Halo {name}', target: 'team', teamId: null,
      maxFollowups: 1, isActive: true,
    },
  ]);

  let teamFetched = false;
  prisma.teamMember.findMany = async () => {
    teamFetched = true;
    return [];
  };

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(teamFetched, false, 'reminder target=team tanpa teamId harus diskip tanpa query teamMember');
});

test('dispatchRemindersForMinute: target=all_active → tidak query teamMember', async () => {
  const prisma = getPrisma() as unknown as AnyPrisma;
  setupBaseStubs(prisma, [
    {
      id: 'r-all', title: 'Semua', time: '07:25',
      days: [0, 1, 2, 3, 4, 5, 6],
      messageTemplate: 'Halo {name}', target: 'all_active', teamId: null,
      maxFollowups: 1, isActive: true,
    },
  ]);

  // empty users to avoid enqueue
  prisma.user.findMany = async () => [];
  let teamFetched = false;
  prisma.teamMember.findMany = async () => {
    teamFetched = true;
    return [];
  };

  await scheduler.dispatchRemindersForMinute('07:25');

  assert.equal(teamFetched, false, 'reminder all_active tidak boleh menyentuh teamMember');
});
