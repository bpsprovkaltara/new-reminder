import { test, vi, beforeEach } from 'vitest';
import assert from 'node:assert/strict';

const dispatchCalls: Array<Record<string, unknown>> = [];
vi.mock('../../src/modules/reminder-delivery', () => ({
  dispatchInitial: async (args: Record<string, unknown>) => {
    dispatchCalls.push(args);
  },
  dispatchDueFollowups: async () => {},
  stopFollowups: async () => {},
}));

vi.hoisted(() => {
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

import { getPrisma } from '../../src/infra/prisma';
import { configure } from '../../src/config/time';
import { defaults } from '../../src/config/defaults';
import { _test as scheduler } from '../../src/modules/scheduler';

function mockPrisma(overrides: {
  holidayCount?: number;
  users?: unknown[];
  definitions?: unknown[];
  participantPhones?: string[];
  leaves?: unknown[];
  completion?: unknown | null;
}) {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.holiday = { count: async () => overrides.holidayCount ?? 0, findMany: async () => [] };
  prisma.user = { findMany: async () => overrides.users ?? [] };
  prisma.reminderDefinition = { findMany: async () => overrides.definitions ?? [] };
  prisma.leaveRequest = { findMany: async () => overrides.leaves ?? [] };
  prisma.reminderCompletion = {
    findUnique: async () => overrides.completion ?? null,
    findMany: async () => (overrides.completion ? [overrides.completion] : []),
  };
  prisma.reminderParticipant = {
    findMany: async () =>
      (overrides.participantPhones ?? []).map((phone) => ({ reminderId: 'custom1', phone })),
  };
}

beforeEach(() => {
  dispatchCalls.length = 0;
  scheduler.resetLastCheckedMinute();
  configure({ date: '2026-08-25', day: '2', time: '07:25' });
});

test('formatMinuteLabel wraps past midnight', () => {
  assert.equal(scheduler.formatMinuteLabel(1439), '23:59');
  assert.equal(scheduler.formatMinuteLabel(1440), '00:00');
  assert.equal(scheduler.formatMinuteLabel(1441), '00:01');
});

test('catch-up crosses midnight boundary', () => {
  scheduler.resetLastCheckedMinute();
  scheduler.getMinutesSinceLastCheck('23:58');
  const wrapped = scheduler.getMinutesSinceLastCheck('00:01');
  assert.deepEqual(wrapped, ['23:59', '00:00', '00:01']);
});

test('all_active reminder dispatches eligible verified active user and skips cold contacts', async () => {
  mockPrisma({
    users: [
      { phone: '628111', name: 'A', isActive: true, contactTrust: 'verified', hariKerja: '[1,2,3,4,5]', maxFollowups: 2 },
      { phone: '628999', name: 'Cold', isActive: true, contactTrust: 'cold', hariKerja: '[1,2,3,4,5]', maxFollowups: 2 },
    ],
    definitions: [
      {
        id: 'absen_pagi',
        target: 'all_active',
        time: '07:25',
        days: '[2]',
        maxFollowups: 3,
      },
    ],
  });
  await scheduler.dispatchRemindersForMinute('07:25');
  assert.equal(dispatchCalls.length, 1);
  assert.equal(dispatchCalls[0]!.phone, '628111');
  assert.equal(dispatchCalls[0]!.reminderId, 'absen_pagi');
});

test('custom target dispatches listed verified participants only', async () => {
  mockPrisma({
    users: [
      { phone: '628222', name: 'B', isActive: true, contactTrust: 'verified', hariKerja: '[1,2,3,4,5]', maxFollowups: 1 },
      { phone: '628333', name: 'C', isActive: true, contactTrust: 'verified', hariKerja: '[1,2,3,4,5]', maxFollowups: 1 },
      { phone: '628444', name: 'Cold', isActive: true, contactTrust: 'cold', hariKerja: '[1,2,3,4,5]', maxFollowups: 1 },
    ],
    definitions: [
      { id: 'custom1', target: 'custom', time: '07:25', days: '[2]', maxFollowups: 2 },
    ],
    participantPhones: ['628222', '628444'],
  });
  await scheduler.dispatchRemindersForMinute('07:25');
  assert.equal(dispatchCalls.length, 1);
  assert.equal(dispatchCalls[0]!.phone, '628222');
});

test('skips inactive, bot phone, wrong slot, leave, and completion', async () => {
  const bot = defaults.BOT_PHONE || '000BOT';
  mockPrisma({
    users: [
      { phone: '628444', name: 'D', isActive: false, hariKerja: '[2]', maxFollowups: 1 },
      { phone: bot, name: 'Bot', isActive: true, hariKerja: '[2]', maxFollowups: 1 },
      { phone: '628555', name: 'E', isActive: true, hariKerja: '[2]', maxFollowups: 1 },
    ],
    definitions: [
      { id: 'r1', target: 'all_active', time: '07:30', days: '[2]', maxFollowups: 1 },
      { id: 'r2', target: 'all_active', time: '07:25', days: 'not-json', maxFollowups: 1 },
      { id: 'r3', target: 'all_active', time: '07:25', days: '[2]', maxFollowups: 1 },
    ],
    leaves: [{ id: 'leave-1' }],
    completion: { phone: '628555', reminderId: 'r3', date: '2026-08-25' },
  });
  await scheduler.dispatchRemindersForMinute('07:25');
  assert.equal(dispatchCalls.length, 0);
});