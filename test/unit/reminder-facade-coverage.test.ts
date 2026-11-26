import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { getPrisma } from '../../src/infra/prisma';
import { getAttendanceHistory } from '../../src/db/facades/reminder';

vi.hoisted(() => {
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

test('getAttendanceHistory maps pagi, sore, and custom reminder ids', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const original = prisma.reminderCompletion;
  prisma.reminderCompletion = {
    findMany: async () => [
      { phone: '6281', date: '2026-01-01', reminderId: 'absen_pagi', confirmedAt: '07:00', method: 'manual' },
      { phone: '6281', date: '2026-01-01', reminderId: 'absen_sore', confirmedAt: '16:00', method: 'auto' },
      { phone: '6281', date: '2026-01-02', reminderId: 'custom', confirmedAt: '09:00', method: 'manual' },
    ],
  };
  try {
    const rows = await getAttendanceHistory('6281', 3);
    assert.equal(rows[0]?.type, 'pagi');
    assert.equal(rows[1]?.type, 'sore');
    assert.equal(rows[2]?.type, 'custom');
  } finally {
    prisma.reminderCompletion = original;
  }
});
