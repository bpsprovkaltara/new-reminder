import { describe, test, expect } from 'vitest';
import {
  PRIORITY_NORMAL,
  PRIORITY_URGENT,
  WAVE_WINDOW_MS,
  allocateWaveSlot,
  computeWaveRelativeExpiresAt,
  computeWaveSlotTiming,
  deterministicDailyShuffle,
} from '../../src/infra/wave-pool';

describe('wave-pool pure helpers', () => {
  test('urgent lane returns zero wave delay and high BullMQ priority without touching Redis', async () => {
    const now = 1_760_000_000_000;
    const slot = await allocateWaveSlot({ priority: 'urgent', nowMs: now });
    expect(slot).toEqual({
      lane: 'urgent',
      waveIndex: 0,
      slotInWave: 0,
      scheduledReleaseAtMs: now,
      delayMs: 0,
      bullPriority: PRIORITY_URGENT,
    });
    expect(PRIORITY_URGENT).toBeLessThan(PRIORITY_NORMAL);
  });

  test('computeWaveSlotTiming spreads recipients across 5-minute windows with intra-wave jitter', () => {
    // Align nowMs to the exact start of a 5-minute window.
    const nowMs = Math.floor(1_760_000_000_000 / WAVE_WINDOW_MS) * WAVE_WINDOW_MS;
    const capacity = 20;

    // Wave 0 slots 0..19 spread across [0, 5min)
    const wave0Delays = Array.from({ length: capacity }, (_, i) =>
      computeWaveSlotTiming({
        nowMs,
        waveIndex: 0,
        slotInWave: i,
        waveCapacity: capacity,
        windowMs: WAVE_WINDOW_MS,
        random: () => 0.5,
      }).delayMs,
    );
    expect(wave0Delays[0]).toBeGreaterThan(0);
    expect(wave0Delays[0]).toBeLessThan(20_000);
    expect(wave0Delays[19]).toBeGreaterThan(280_000);
    expect(wave0Delays[19]).toBeLessThan(WAVE_WINDOW_MS);
    // Strictly increasing across slots when random is constant
    for (let i = 1; i < wave0Delays.length; i += 1) {
      expect(wave0Delays[i]!).toBeGreaterThan(wave0Delays[i - 1]!);
    }

    // Wave 1 slot 0 lands inside [5min, 10min)
    const wave1 = computeWaveSlotTiming({
      nowMs,
      waveIndex: 1,
      slotInWave: 0,
      waveCapacity: capacity,
      windowMs: WAVE_WINDOW_MS,
      random: () => 0.25,
    });
    expect(wave1.delayMs).toBeGreaterThanOrEqual(WAVE_WINDOW_MS);
    expect(wave1.delayMs).toBeLessThan(WAVE_WINDOW_MS * 2);
    expect(wave1.scheduledReleaseAtMs).toBe(nowMs + wave1.delayMs);

    // Wave 2 slot 5 lands inside [10min, 15min)
    const wave2 = computeWaveSlotTiming({
      nowMs,
      waveIndex: 2,
      slotInWave: 5,
      waveCapacity: capacity,
      windowMs: WAVE_WINDOW_MS,
      random: () => 0.5,
    });
    expect(wave2.delayMs).toBeGreaterThanOrEqual(WAVE_WINDOW_MS * 2);
    expect(wave2.delayMs).toBeLessThan(WAVE_WINDOW_MS * 3);
  });

  test('computeWaveRelativeExpiresAt anchors SLA to scheduledReleaseAtMs rather than intake time', () => {
    const intakeAt = 1_760_000_000_000;
    const wave3ReleaseAt = intakeAt + 15 * 60_000;
    const slaMs = 15 * 60_000;
    const expiresAt = computeWaveRelativeExpiresAt(wave3ReleaseAt, slaMs);
    expect(expiresAt).toBe(intakeAt + 30 * 60_000);
    // Still valid 5 minutes after wave 3 release (20 minutes after intake)
    expect(wave3ReleaseAt + 5 * 60_000 <= expiresAt).toBe(true);
    // Expired 16 minutes after wave 3 release
    expect(wave3ReleaseAt + 16 * 60_000 > expiresAt).toBe(true);
  });

  test('deterministicDailyShuffle is deterministic for a date+reminder, order-independent, and rotates across days', () => {
    const recipients = Array.from({ length: 25 }, (_, i) => ({
      phone: `6281200000${String(i).padStart(2, '0')}`,
      name: `Pegawai ${i}`,
    }));
    const reversed = [...recipients].reverse();

    const day1A = deterministicDailyShuffle(recipients, {
      date: '2026-12-20',
      reminderId: 'absen_pagi',
      getPhone: (r) => r.phone,
    });
    const day1B = deterministicDailyShuffle(reversed, {
      date: '2026-12-20',
      reminderId: 'absen_pagi',
      getPhone: (r) => r.phone,
    });
    const day2 = deterministicDailyShuffle(recipients, {
      date: '2026-12-21',
      reminderId: 'absen_pagi',
      getPhone: (r) => r.phone,
    });
    const otherReminder = deterministicDailyShuffle(recipients, {
      date: '2026-12-20',
      reminderId: 'absen_sore',
      getPhone: (r) => r.phone,
    });

    expect(day1A.map((r) => r.phone)).toEqual(day1B.map((r) => r.phone));
    expect(day1A.map((r) => r.phone)).not.toEqual(recipients.map((r) => r.phone));
    expect(day1A.map((r) => r.phone)).not.toEqual(day2.map((r) => r.phone));
    expect(day1A.map((r) => r.phone)).not.toEqual(otherReminder.map((r) => r.phone));
    // Preserves all recipients with no duplicates
    expect(new Set(day1A.map((r) => r.phone)).size).toBe(recipients.length);
  });
});
