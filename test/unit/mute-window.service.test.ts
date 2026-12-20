import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { parseMuteArgs, addDaysIso } from '../../src/services/mute-window.service';

describe('mute-window.service: parseMuteArgs', () => {
  // 2026-12-21 is a Monday (day 1)
  const TODAY = '2026-12-21';

  test('0 args returns today-only mute window (1 day)', () => {
    const res = parseMuteArgs('', TODAY, 14);
    assert.deepEqual(res, {
      ok: true,
      startDate: TODAY,
      endDate: TODAY,
      days: 1,
      reason: 'Cuti',
      explicit: false,
    });
  });

  test('parses besok with optional note', () => {
    const res = parseMuteArgs('besok Dinas luar', TODAY, 14);
    assert.deepEqual(res, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-22',
      days: 2,
      reason: 'Dinas luar',
      explicit: true,
    });
  });

  test('parses 3h and 3 hari with optional note', () => {
    const shortRes = parseMuteArgs('3h', TODAY, 14);
    assert.deepEqual(shortRes, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-23',
      days: 3,
      reason: 'Cuti',
      explicit: true,
    });

    const longRes = parseMuteArgs('3 hari Sakit demam', TODAY, 14);
    assert.deepEqual(longRes, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-23',
      days: 3,
      reason: 'Sakit demam',
      explicit: true,
    });
  });

  test('parses upcoming Indonesian weekday names', () => {
    // TODAY is Monday 2026-12-21 -> jumat is Friday 2026-12-25 (5 days inclusive)
    const fri = parseMuteArgs('jumat Perjadin', TODAY, 14);
    assert.deepEqual(fri, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-25',
      days: 5,
      reason: 'Perjadin',
      explicit: true,
    });

    // Same weekday rolls to next week (Monday 2026-12-28, 8 days inclusive)
    const nextMon = parseMuteArgs('senin', TODAY, 14);
    assert.deepEqual(nextMon, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-28',
      days: 8,
      reason: 'Cuti',
      explicit: true,
    });
  });

  test('parses DD-MM, DD-MM-YYYY, YYYY-MM-DD, and YYYY-MM-DD..DD', () => {
    const ddmm = parseMuteArgs('24-12 Libur keluarga', TODAY, 14);
    assert.deepEqual(ddmm, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-24',
      days: 4,
      reason: 'Libur keluarga',
      explicit: true,
    });

    // DD-MM earlier than today rolls over to next year (2027-01-02 -> 13 days)
    const rollover = parseMuteArgs('02-01', TODAY, 14);
    assert.deepEqual(rollover, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2027-01-02',
      days: 13,
      reason: 'Cuti',
      explicit: true,
    });

    const ddmmyyyy = parseMuteArgs('25-12-2026 Natal', TODAY, 14);
    assert.deepEqual(ddmmyyyy, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-25',
      days: 5,
      reason: 'Natal',
      explicit: true,
    });

    const iso = parseMuteArgs('2026-12-26', TODAY, 14);
    assert.deepEqual(iso, {
      ok: true,
      startDate: '2026-12-21',
      endDate: '2026-12-26',
      days: 6,
      reason: 'Cuti',
      explicit: true,
    });

    const range = parseMuteArgs('2026-12-22..25 Training', TODAY, 14);
    assert.deepEqual(range, {
      ok: true,
      startDate: '2026-12-22',
      endDate: '2026-12-25',
      days: 4,
      reason: 'Training',
      explicit: true,
    });
  });

  test('enforces max self-service mute days cap', () => {
    const okMax = parseMuteArgs('14h', TODAY, 14);
    assert.equal(okMax.ok, true);

    const over = parseMuteArgs('15h', TODAY, 14);
    assert.deepEqual(over, {
      ok: false,
      error: 'exceeds_max_days',
      days: 15,
      maxDays: 14,
    });

    const customCap = parseMuteArgs('5h', TODAY, 3);
    assert.deepEqual(customCap, {
      ok: false,
      error: 'exceeds_max_days',
      days: 5,
      maxDays: 3,
    });
  });

  test('rejects invalid dates, past dates, reversed ranges, and unknown formats', () => {
    assert.deepEqual(parseMuteArgs('31-02', TODAY, 14), { ok: false, error: 'invalid_date' });
    assert.deepEqual(parseMuteArgs('2026-12-20', TODAY, 14), { ok: false, error: 'past_date' });
    assert.deepEqual(parseMuteArgs('2026-12-25..22', TODAY, 14), { ok: false, error: 'invalid_range' });
    assert.deepEqual(parseMuteArgs('0h', TODAY, 14), { ok: false, error: 'invalid_format' });
    assert.deepEqual(parseMuteArgs('bukan-tanggal', TODAY, 14), { ok: false, error: 'invalid_format' });
  });

  test('addDaysIso handles month and year boundaries', () => {
    assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
    assert.equal(addDaysIso('2026-02-28', 1), '2026-03-01');
  });
});
