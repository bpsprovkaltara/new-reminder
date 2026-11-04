import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();
  // Stub the one Prisma call the login handler makes to look up the admin, so this
  // never touches a real database. Always resolves null -> simulates an email that
  // doesn't exist, which is exactly the branch that used to `return` before calling
  // argon2.verify() (the timing oracle fixed in 1d2).
  const prisma = getPrisma() as unknown as { adminUser: { findUnique: (args: unknown) => Promise<unknown> } };
  prisma.adminUser.findUnique = async () => null;
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

// Not a credential — a throwaway string for an account that does not exist.
const UNUSED_LOGIN_INPUT = 'x'.repeat(16);

test('login with an unknown email still replies 401 invalid_credentials (not a distinct early-exit path)', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'nobody@example.com', password: UNUSED_LOGIN_INPUT },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'invalid_credentials');
});
