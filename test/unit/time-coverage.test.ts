import { test, vi, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import {
  configure,
  getCurrentDate,
  getCurrentDay,
  getCurrentDateTimeIso,
  getCurrentTime,
  getSpeedMultiplier,
  getStatusLabel,
  isSimulated,
} from '../../src/config/time';

afterEach(() => {
  configure({});
  vi.useRealTimers();
});

test('configure validates time, date, and day', () => {
  assert.throws(() => configure({ time: '7:05' }), /HH:MM/);
  assert.throws(() => configure({ time: '25:00' }), /out of range/);
  assert.throws(() => configure({ date: '2026/01/01' }), /YYYY-MM-DD/);
  assert.throws(() => configure({ day: '9' }), /0\.\.6/);
});

test('fixed simulation yields stable WITA date, time, and day', () => {
  configure({ date: '2026-03-15', time: '14:30', day: '0' });
  assert.equal(isSimulated(), true);
  assert.equal(getCurrentDate(), '2026-03-15');
  assert.equal(getCurrentTime(), '14:30');
  assert.equal(getCurrentDay(), 0);
  assert.equal(getCurrentDateTimeIso(), '2026-03-15T14:30:00+08:00');
});

test('speed multiplier advances simulated clock', async () => {
  vi.useFakeTimers();
  configure({ date: '2026-06-01', time: '08:00', speed: '60' });
  assert.equal(getSpeedMultiplier(), 60);
  assert.match(getStatusLabel(), /^simulated x60$/);
  const t0 = getCurrentTime();
  await vi.advanceTimersByTimeAsync(60_000);
  const t1 = getCurrentTime();
  assert.notEqual(t0, t1);
});

test('without simulation getCurrentDate follows Asia/Makassar formatting', () => {
  configure({});
  assert.equal(isSimulated(), false);
  assert.equal(getStatusLabel(), 'production');
  assert.match(getCurrentDate(), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(getCurrentTime(), /^\d{2}:\d{2}$/);
  assert.ok(getCurrentDay() >= 0 && getCurrentDay() <= 6);
});