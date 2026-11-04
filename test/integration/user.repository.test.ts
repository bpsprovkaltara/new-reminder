import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';

// DATABASE_URL points at this worktree's run DB (test/support/test-env.ts, integration setupFiles).
describe('UserRepository integration', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });

  afterAll(async () => {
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
