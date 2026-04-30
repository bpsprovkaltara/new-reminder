import { describe, before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';

const dbUrl = process.env.DATABASE_URL_TEST?.trim()
  || (process.env.RUN_INTEGRATION_TESTS === '1' ? process.env.DATABASE_URL?.trim() : undefined);
const run = Boolean(dbUrl);

if (run && dbUrl && !process.env.DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = dbUrl;
}

(run ? describe : describe.skip)('UserRepository integration', () => {
  before(async () => {
    await getPrisma().$connect();
  });

  after(async () => {
    await disconnectPrisma();
  });

  test('findByPhone returns inserted user', async () => {
    const prisma = getPrisma();
    const phone = `62899${Date.now()}`;
    await userRepo.upsertUserRow(prisma, phone, 'Repo Test User', 'user');
    const row = await userRepo.findUserByPhone(prisma, phone);
    assert.ok(row);
    assert.equal(row?.name, 'Repo Test User');
    assert.equal(row?.phone, phone);
    await prisma.user.delete({ where: { phone } });
  });
});
