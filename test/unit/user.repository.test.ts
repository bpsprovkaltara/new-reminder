import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { upsertUserRow } from '../../src/repositories/user.repository';

test('upsertUserRow updates role for existing users', async () => {
  let args: unknown;
  const prisma = {
    user: {
      upsert: async (input: unknown) => {
        args = input;
      },
    },
  } as PrismaClient;

  await upsertUserRow(prisma, '6281234567890', 'Admin User', 'admin');

  assert.deepEqual(args, {
    where: { phone: '6281234567890' },
    create: { phone: '6281234567890', name: 'Admin User', role: 'admin', isActive: true },
    update: { name: 'Admin User', role: 'admin' },
  });
});
