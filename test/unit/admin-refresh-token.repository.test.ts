import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { rotateToken } from '../../src/repositories/admin-refresh-token.repository';

const NEW_TOKEN = {
  id: 'new-token-1',
  adminUserId: 'admin-1',
  tokenHash: 'hash-1',
  familyId: 'family-1',
  sessionExpiresAt: null,
  expiresAt: new Date('2030-01-01T00:00:00Z'),
};

test('rotateToken claims the old token and creates the new one inside a transaction', async () => {
  const ops: unknown[] = [];
  const tx = {
    adminRefreshToken: {
      updateMany: async (args: unknown) => {
        ops.push(['updateMany', args]);
        return { count: 1 };
      },
      create: async (args: unknown) => {
        ops.push(['create', args]);
        return {};
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
  } as unknown as PrismaClient;

  const result = await rotateToken(prisma, { oldTokenId: 'old-token-1', newToken: NEW_TOKEN });

  assert.equal(result, true);
  const [updateOp, createOp] = ops as [unknown[], unknown[]];
  assert.equal(updateOp[0], 'updateMany');
  const updateArgs = updateOp[1] as { where: { id: string; revokedAt: null }; data: { rotatedAt: Date; revokedAt: Date } };
  // The claim is conditional on revokedAt still being null — that's what makes two
  // concurrent rotations of the same token mutually exclusive.
  assert.deepEqual(updateArgs.where, { id: 'old-token-1', revokedAt: null });
  assert.ok(updateArgs.data.rotatedAt instanceof Date);
  assert.ok(updateArgs.data.revokedAt instanceof Date);
  assert.equal(createOp[0], 'create');
  assert.deepEqual((createOp[1] as { data: unknown }).data, {
    id: NEW_TOKEN.id,
    adminUserId: NEW_TOKEN.adminUserId,
    tokenHash: NEW_TOKEN.tokenHash,
    familyId: NEW_TOKEN.familyId,
    sessionExpiresAt: null,
    expiresAt: NEW_TOKEN.expiresAt,
    userAgentHash: null,
    ipHash: null,
  });
});

test('rotateToken returns false and skips create() when the old token was already claimed', async () => {
  let createCalled = false;
  const tx = {
    adminRefreshToken: {
      updateMany: async () => ({ count: 0 }),
      create: async () => {
        createCalled = true;
        return {};
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
  } as unknown as PrismaClient;

  const result = await rotateToken(prisma, { oldTokenId: 'old-token-2', newToken: NEW_TOKEN });

  assert.equal(result, false);
  assert.equal(createCalled, false);
});
