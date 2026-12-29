import { expect, test, vi } from 'vitest';

const sync = vi.hoisted(() => ({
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

test('Menara sync runs every interval and adds one full snapshot a day, retried until it succeeds', async () => {
  vi.useFakeTimers();
  await tick('2027-08-25T08:00'); // settles the process start date
  sync.runMenaraIncremental.mockClear();
  sync.runMenaraSnapshot.mockClear();

  await tick('2027-08-25T08:05');
  expect(sync.runMenaraIncremental).toHaveBeenCalledTimes(0);
  await tick('2027-08-25T08:10');
  expect(sync.runMenaraIncremental).toHaveBeenCalledTimes(1);
  expect(sync.runMenaraSnapshot).toHaveBeenCalledTimes(0);

  sync.runMenaraSnapshot.mockRejectedValueOnce(new Error('down'));
  await tick('2027-08-26T08:00');
  await tick('2027-08-26T08:10');
  await tick('2027-08-26T08:20');
  expect(sync.runMenaraIncremental).toHaveBeenCalledTimes(4);
  expect(sync.runMenaraSnapshot).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
