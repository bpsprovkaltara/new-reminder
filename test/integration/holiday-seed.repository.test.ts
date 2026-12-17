import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as holidayRepo from '../../src/repositories/holiday.repository';
import { HOLIDAY_SEED } from '../../src/data/holiday-seed';

const dates = HOLIDAY_SEED.map((r) => r.date);

describe('holiday seed insertMissing', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });
  afterAll(async () => {
    await getPrisma().holiday.deleteMany({ where: { date: { in: dates } } });
    await disconnectPrisma();
  });

  test('idempoten dan tidak menimpa baris admin', async () => {
    const prisma = getPrisma();
    await prisma.holiday.deleteMany({ where: { date: { in: dates } } });
    await holidayRepo.upsertHoliday(prisma, '2026-08-17', 'Edit admin', false);

    const first = await holidayRepo.insertMissing(prisma, [...HOLIDAY_SEED]);
    assert.equal(first, HOLIDAY_SEED.length - 1);
    assert.equal((await holidayRepo.findOne(prisma, '2026-08-17'))?.name, 'Edit admin');
    assert.equal((await holidayRepo.findOne(prisma, '2027-03-09'))?.is_national, false);

    assert.equal(await holidayRepo.insertMissing(prisma, [...HOLIDAY_SEED]), 0);
  });
});
