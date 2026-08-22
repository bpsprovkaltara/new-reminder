import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { clearForPeriod } from '../../src/repositories/auto-resend.repository';

test('clearForPeriod deletes all auto-resend state for a phone within the date range', async () => {
  let capturedInput: unknown;
  const prisma = {
    autoResendState: {
      deleteMany: async (input: unknown) => {
        capturedInput = input;
        return { count: 2 };
      },
    },
  } as unknown as PrismaClient;

  await clearForPeriod(prisma, '628123', '2026-04-25', '2026-04-27');

  assert.deepEqual(capturedInput, {
    where: {
      phone: '628123',
      date: { gte: '2026-04-25', lte: '2026-04-27' },
    },
  });
});
