import { test, vi, beforeEach, afterEach, describe, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.REMINDER_ROLE = 'scheduler';
  process.env.HOLIDAY_SYNC_ENABLED = 'true';
});

const dispatchCalls: Array<Record<string, unknown>> = [];
const acquireLock = vi.fn(async () => true);
const stopFollowups = vi.fn(async () => {});
const dispatchDueFollowups = vi.fn(async () => {});
const clearDailyRuntimeState = vi.fn(async () => {});
const syncNationalHolidays = vi.fn(async () => {});
const syncIfStale = vi.fn(async () => {});
const enqueueHealthReport = vi.fn(async () => {});

vi.mock('../../src/queues/reminder-queue', () => ({
  enqueueHealthReport: (...args: unknown[]) => enqueueHealthReport(...args),
}));

vi.mock('../../src/services/operational-settings.service', () => ({
  operationalSettings: {
    getAll: vi.fn(async () => ({
      'botHealth.reportMode': 'daily',
      'botHealth.reportTime': '06:00',
      'botHealth.reportIntervalHours': 6,
      'botHealth.minOutageMinutes': 30,
      'botHealth.failureAlertCooldownMinutes': 10,
      'botHealth.alertWebhookUrl': '',
      'externalSync.holidaySyncEnabled': true,
      'externalSync.holidaySyncTime': '03:00',
    })),
    get: vi.fn(async (key: string) => (key === 'externalSync.holidaySyncEnabled' ? true : undefined)),
  },
}));

vi.mock('../../src/infra/scheduler-lock', () => ({
  acquireOrRenewSchedulerLock: (...args: unknown[]) => acquireLock(...args),
  releaseSchedulerLock: vi.fn(async () => {}),
}));

vi.mock('../../src/modules/reminder-delivery', () => ({
  dispatchInitial: async (args: Record<string, unknown>) => {
    dispatchCalls.push(args);
    if (args.phone === '628ERR') throw new Error('dispatch boom');
  },
  dispatchDueFollowups: (...args: unknown[]) => dispatchDueFollowups(...args),
  stopFollowups: (...args: unknown[]) => stopFollowups(...args),
}));

vi.mock('../../src/services/holiday-sync.service', () => ({
  syncIfStale: (...args: unknown[]) => syncIfStale(...args),
  syncNationalHolidays: (...args: unknown[]) => syncNationalHolidays(...args),
}));

import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import { configure } from '../../src/config/time';
import { defaults } from '../../src/config/defaults';
import {
  _test as schedulerTest,
  startScheduler,
  stopScheduler,
  getSchedulerHealth,
  onReminderSent,
} from '../../src/modules/scheduler';

function mockPrisma(overrides: {
  holidayCount?: number;
  users?: unknown[];
  definitions?: unknown[];
  participantPhones?: string[];
  leaves?: unknown[];
  completion?: unknown | null;
  stats?: Record<string, unknown>;
  deliveryCounts?: Array<{ status: string; count: number }>;
}) {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.holiday = { count: async () => overrides.holidayCount ?? 0 };
  prisma.user = {
    findMany: async () => overrides.users ?? [],
    count: async () => (overrides.users ?? []).length,
  };
  prisma.reminderDefinition = { findMany: async () => overrides.definitions ?? [] };
  prisma.leaveRequest = { findMany: async () => overrides.leaves ?? [] };
  prisma.reminderCompletion = { findUnique: async () => overrides.completion ?? null };
  prisma.attendanceLog = { findUnique: async () => null };
  prisma.reminderParticipant = {
    findMany: async () =>
      (overrides.participantPhones ?? []).map((phone) => ({ phone })),
  };
  prisma.reminderDelivery = {
    groupBy: async () => overrides.deliveryCounts ?? [],
  };
  prisma.leaveRequest.count = async () => overrides.stats?.onLeaveToday ?? 0;
  prisma.user.count = async () => overrides.stats?.totalUsers ?? 0;
}

beforeEach(() => {
  dispatchCalls.length = 0;
  schedulerTest.resetLastCheckedMinute();
  acquireLock.mockReset();
  acquireLock.mockResolvedValue(true);
  stopFollowups.mockClear();
  dispatchDueFollowups.mockClear();
  clearDailyRuntimeState.mockClear();
  syncNationalHolidays.mockClear();
  syncIfStale.mockClear();
  configure({ date: '2026-08-25', day: '2', time: '07:25' });
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderDelivery = {
    groupBy: async () => [],
  };
  prisma.runtimeDailyState = { deleteMany: async () => ({ count: 0 }) };
  mockPrisma({});
});

afterEach(async () => {
  await stopScheduler();
  vi.useRealTimers();
});

describe('dispatchRemindersForMinute deep branches', () => {
  test('menyaring user tanpa hari kerja, tanpa telepon, dan hari reminder tidak cocok', async () => {
    const usersSpy = vi.spyOn(db, 'getAllUsers').mockResolvedValue([
      { phone: '', name: 'Empty', isActive: true, hariKerja: '[2]', maxFollowups: 1, role: 'user' },
      { phone: defaults.BOT_PHONE, name: 'Bot', isActive: true, hariKerja: '[2]', maxFollowups: 1, role: 'user' },
      { phone: '628777', name: 'OffDay', isActive: true, hariKerja: '[3]', maxFollowups: 1, role: 'user' },
    ] as never);
    const defsSpy = vi.spyOn(db, 'listReminderDefinitions').mockResolvedValue([
      { id: 'r1', target: 'all_active', time: '07:26', days: '[2]', maxFollowups: 1, enabled: true },
    ] as never);
    onTestFinished(() => {
      usersSpy.mockRestore();
      defsSpy.mockRestore();
    });
    await schedulerTest.dispatchRemindersForMinute('07:26');
    assert.equal(dispatchCalls.length, 0);
  });

  test('custom target: jadwal lain, JSON rusak, dan peserta tidak eligible diabaikan', async () => {
    vi.spyOn(db, 'listUsersByPhones').mockResolvedValue([
      { phone: '628111', name: 'Ok', isActive: true, contactTrust: 'verified', hariKerja: '[2]', maxFollowups: 1, role: 'user' },
      { phone: '628222', name: 'Off', isActive: true, contactTrust: 'verified', hariKerja: '[3]', maxFollowups: 1, role: 'user' },
      { phone: '628444', name: 'Dead', isActive: false, contactTrust: 'verified', hariKerja: '[2]', maxFollowups: 1, role: 'user' },
    ] as never);
    const defsSpy = vi.spyOn(db, 'listActiveRemindersByTime').mockResolvedValue([
      { id: 'bad', target: 'custom', time: '07:27', days: '{', maxFollowups: 1, isActive: true },
      { id: 'wrong_day', target: 'custom', time: '07:27', days: '[3]', maxFollowups: 1, isActive: true },
      { id: 'wrong_all_active_day', target: 'all_active', time: '07:27', days: '[3]', maxFollowups: 1, isActive: true },
      { id: 'ok', target: 'custom', time: '07:27', days: '[2]', maxFollowups: 1, isActive: true },
    ] as never);
    const partSpy = vi.spyOn(db, 'listReminderParticipantPhonesForIds').mockImplementation(async (ids: string[]) => {
      const m = new Map<string, string[]>();
      if (ids.includes('ok')) m.set('ok', ['628111', '628222', defaults.BOT_PHONE, '628444', '628999']);
      return m;
    });
    vi.spyOn(db, 'listActiveMutedPhones').mockResolvedValue(new Set());
    vi.spyOn(db, 'listCompletedKeysForDate').mockResolvedValue(new Set());
    onTestFinished(() => {
      defsSpy.mockRestore();
      partSpy.mockRestore();
      vi.restoreAllMocks();
    });
    await schedulerTest.dispatchRemindersForMinute('07:27');
    assert.deepEqual(partSpy.mock.calls, [[['ok']]]);
    const phones = dispatchCalls.map((c) => c.phone);
    assert.deepEqual(phones, ['628111']);
  });

  test('kegagalan dispatchInitial tidak menghentikan pengingat lain', async () => {
    vi.spyOn(db, 'listActiveVerifiedUsers').mockResolvedValue([
      { phone: '628ERR', name: 'Boom', isActive: true, contactTrust: 'verified', hariKerja: '[2]', maxFollowups: 1, role: 'user' },
      { phone: '628OK', name: 'Fine', isActive: true, contactTrust: 'verified', hariKerja: '[2]', maxFollowups: 1, role: 'user' },
    ] as never);
    vi.spyOn(db, 'listActiveRemindersByTime').mockResolvedValue([
      { id: 'r1', target: 'all_active', time: '07:25', days: '[2]', maxFollowups: 1, isActive: true },
    ] as never);
    vi.spyOn(db, 'listActiveMutedPhones').mockResolvedValue(new Set());
    vi.spyOn(db, 'listCompletedKeysForDate').mockResolvedValue(new Set());
    onTestFinished(() => vi.restoreAllMocks());
    await schedulerTest.dispatchRemindersForMinute('07:25');
    assert.equal(dispatchCalls.length, 2);
    assert.ok(dispatchCalls.some((c) => c.phone === '628OK'));
  });
});

describe('scheduler tick lifecycle', () => {
  test('follower tanpa lock hanya mengejar menit, tidak dispatch', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    acquireLock.mockResolvedValue(false);
    configure({ date: '2026-08-25', day: '2', time: '07:30' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    await vi.advanceTimersByTimeAsync(50);
    await stopScheduler();
    assert.equal(dispatchDueFollowups.mock.calls.length, 0);
    assert.equal(dispatchCalls.length, 0);
  });

  test('leader menjalankan daily cleanup, health log, dan holiday sync', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const clearSpy = vi.spyOn(db, 'clearDailyRuntimeState').mockResolvedValue();
    const statsSpy = vi.spyOn(db, 'getUserStatsForDate').mockResolvedValue({
      totalUsers: 3,
      activeUsers: 2,
      onLeaveToday: 1,
      completionSummary: [{ reminderId: 'r1', title: 'A', count: 1 }],
    });
    const countSpy = vi.spyOn(db, 'countDeliveriesByDateStatus').mockResolvedValue([
      { status: 'SENT', count: 2 },
      { status: 'FAILED', count: 0 },
      { status: 'EXPIRED', count: 0 },
      { status: 'SKIPPED', count: 0 },
    ]);
    onTestFinished(() => {
      clearSpy.mockRestore();
      statsSpy.mockRestore();
      countSpy.mockRestore();
    });
    mockPrisma({});

    configure({ date: '2026-08-26', day: '2', time: '00:00' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    await vi.advanceTimersByTimeAsync(50);
    await stopScheduler();
    assert.equal(clearSpy.mock.calls.length, 1);
    assert.ok(stopFollowups.mock.calls.length >= 1);

    stopFollowups.mockClear();
    configure({ date: '2026-08-26', day: '2', time: '06:00' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    await vi.advanceTimersByTimeAsync(50);
    await stopScheduler();
    assert.equal(statsSpy.mock.calls.length, 1);

    syncNationalHolidays.mockClear();
    configure({ date: '2026-08-27', day: '2', time: '03:00' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    await vi.advanceTimersByTimeAsync(50);
    await stopScheduler();
    assert.equal(syncNationalHolidays.mock.calls.length, 1);
  });

  test('startScheduler idempotent dan getSchedulerHealth mencatat tick', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    configure({ date: '2026-08-25', day: '2', time: '07:40' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    startScheduler();
    await vi.advanceTimersByTimeAsync(100);
    const health = getSchedulerHealth();
    assert.equal(health.running, true);
    assert.ok(health.lastTickAt, 'tick tercatat');
    await stopScheduler();
    assert.equal(getSchedulerHealth().running, false);
  });

  test('onReminderSent meneruskan pendaftaran callback', () => {
    let hits = 0;
    const off = onReminderSent(() => {
      hits += 1;
    });
    onTestFinished(() => off());
    off();
    assert.equal(hits, 0);
  });

  test('leader tick memanggil dispatchDueFollowups', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockPrisma({ users: [], definitions: [] });
    configure({ date: '2026-08-25', day: '2', time: '08:00' });
    schedulerTest.resetLastCheckedMinute();
    startScheduler();
    await vi.advanceTimersByTimeAsync(50);
    await stopScheduler();
    assert.ok(dispatchDueFollowups.mock.calls.length >= 1);
  });
});