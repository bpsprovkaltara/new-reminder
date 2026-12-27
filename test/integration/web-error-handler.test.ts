import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';

let app: WebApp;

beforeAll(async () => {
  app = await buildWebApp();
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

test('malformed JSON body -> 400 with a generic code, not the parser message', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: '{not valid json',
  });
  assert.equal(res.statusCode, 400);
  const body = res.json() as Record<string, unknown>;
  assert.equal(body.error, 'bad_request');
  assert.equal(Object.keys(body).length, 1, `response leaked extra fields: ${res.body}`);
});

test('a client that disconnects does not cut the handler short', async () => {
  const client = new AbortController();
  const response = app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'nobody@example.com', password: 'whatever' },
    signal: client.signal,
  });
  setTimeout(() => client.abort(), 5); // the password check takes longer
  assert.equal((await response).statusCode, 401);
});

test('an unhandled exception in a handler -> 500 with a generic code, message/stack not leaked', async () => {
  const prisma = getPrisma() as unknown as { adminUser: { findUnique: (args: unknown) => Promise<unknown> } };
  prisma.adminUser.findUnique = async () => {
    throw new Error('super-secret internal db detail');
  };

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'someone@example.com', password: 'whatever' },
  });

  assert.equal(res.statusCode, 500);
  const body = res.json() as Record<string, unknown>;
  assert.equal(body.error, 'internal_error');
  assert.ok(!res.body.includes('super-secret'), `response leaked handler error detail: ${res.body}`);
  assert.ok(!res.body.includes('.ts:'), `response leaked a stack trace: ${res.body}`);
});
