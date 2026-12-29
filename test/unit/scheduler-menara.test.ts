import { expect, test, vi } from 'vitest';

const sync = vi.hoisted(() => ({
  MenaraSyncError: class extends Error {
    constructor(public code: string) { super(code); }
  },
  isMenaraSyncConfigured: () => true,
  runMenaraIncremental: vi.fn(async () => undefined),
  runMenaraSnapshot: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/menara-sync.service', () => sync);
vi.mock('../../src/services/operational-settings.service', () => ({
  operationalSettings: { get: async () => 10 },
}));

import { _test as scheduler } from '../../src/modules/scheduler';

/** One scheduler tick at a WITA time. */
async function tick(time: string) {
  vi.setSystemTime(new Date(`${time}:00+08:00`));
  await scheduler.maybeRunMenaraSync();
  await vi.advanceTimersByTimeAsync(0);
}

const calls = () => [sync.runMenaraIncremental.mock.calls.length, sync.runMenaraSnapshot.mock.calls.length];

test('Menara sync runs every interval and one full snapshot a day, even when an event cannot be read', async () => {
  vi.useFakeTimers();
  sync.runMenaraIncremental.mockRejectedValueOnce(new sync.MenaraSyncError('INITIAL_SNAPSHOT_REQUIRED'));
  await tick('2027-08-25T08:00');
  expect(calls()).toEqual([1, 0]); // never starts the first snapshot by itself

  await tick('2027-08-25T08:05');
  expect(calls()).toEqual([1, 0]);
  await tick('2027-08-25T08:10');
  expect(calls()).toEqual([2, 1]);
  await tick('2027-08-25T08:20');
  expect(calls()).toEqual([3, 1]);

  sync.runMenaraSnapshot.mockRejectedValueOnce(new Error('down'));
  await tick('2027-08-26T08:00');
  expect(calls()).toEqual([4, 2]);
  // Menara rejects the cursor (restored from a backup): wait for a person, take no snapshot.
  sync.runMenaraIncremental.mockRejectedValueOnce(new sync.MenaraSyncError('HTTP_ERROR'));
  await tick('2027-08-26T08:10');
  expect(calls()).toEqual([5, 2]);
  sync.runMenaraIncremental.mockRejectedValueOnce(new sync.MenaraSyncError('CONTRACT_ERROR'));
  await tick('2027-08-26T08:20');
  await tick('2027-08-26T08:30');
  expect(calls()).toEqual([7, 3]);
  vi.useRealTimers();
});
