import { test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';

// The route label must be the route template: raw URLs carry phone numbers and are unbounded.
// Dynamic imports so env.ts snapshots the env below.
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
let closeRedis: () => Promise<void>;
let metricsText: () => Promise<string>;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);

  const [{ buildWebApp }, redis, { metrics }] = await Promise.all([
    import('../../src/web/server'),
    import('../../src/infra/redis'),
    import('../../src/metrics'),
  ]);
  closeRedis = redis.closeRedis;
  metricsText = () => metrics.register.metrics();

  app = await buildWebApp();
  app.get('/__test/users/:phone', async () => ({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

test('label route berisi template, bukan nomor HP', async () => {
  await app.inject({ method: 'GET', url: '/__test/users/628123456789' });
  const text = await metricsText();
  assert.match(text, /route="\/__test\/users\/:phone"/);
  assert.doesNotMatch(text, /628123456789/);
});

test('request tanpa route tercatat unmatched', async () => {
  await app.inject({ method: 'GET', url: '/no-such-path-xyz' });
  const text = await metricsText();
  assert.match(text, /route="unmatched"/);
  assert.doesNotMatch(text, /no-such-path-xyz/);
});
