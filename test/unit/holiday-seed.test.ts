import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { HOLIDAY_SEED, validateHolidaySeed } from '../../src/data/holiday-seed';

describe('holiday seed data', () => {
  it('valid, tanpa tanggal ganda, jumlah sesuai SKB 2026 dan 2027', () => {
    const rows = validateHolidaySeed(HOLIDAY_SEED);
    const count = (y: string, national: boolean) =>
      rows.filter((r) => r.date.startsWith(y) && r.isNational === national).length;
    assert.equal(count('2026', true), 17);
    assert.equal(count('2026', false), 8);
    assert.equal(count('2027', true), 18);
    assert.equal(count('2027', false), 8);
  });

  it('menolak tanggal rusak atau ganda', () => {
    assert.throws(() => validateHolidaySeed([{ date: '2026-13-40', name: 'x', isNational: true }]), /tidak valid/);
    const r = { date: '2026-01-01', name: 'x', isNational: true };
    assert.throws(() => validateHolidaySeed([r, r]), /duplikat/);
  });
});
