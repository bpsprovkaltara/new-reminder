import { test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import type { WebApp } from './support/web-app';

// The route label must be the route template: raw URLs carry phone numbers and are unbounded.
// Dynamic imports so env.ts snapshots the env below.

let app: WebApp;
let closeRedis: () => Promise<void>;
let metricsText: () => Promise<string>;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);

  const [{ buildWebApp }, redis, { metrics }] = await Promise.all([
    import('./support/web-app'),
    import('../../src/infra/redis'),
    import('../../src/metrics'),
  ]);
  closeRedis = redis.closeRedis;
  metricsText = () => metrics.register.metrics();

  app = await buildWebApp();
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

test('label route berisi template, bukan nomor HP', async () => {
  await app.inject({ method: 'PATCH', url: '/api/v1/users/628123456789', payload: {} });
  await app.inject({ url: '/api/v1/auth/me' });
  const text = await metricsText();
  assert.match(text, /method="PATCH",route="\/api\/v1\/users\/:phone",status="401"/);
  assert.match(text, /method="GET",route="\/api\/v1\/auth\/me",status="401"/);
  assert.doesNotMatch(text, /628123456789/);
});

test('request tanpa route tercatat unmatched', async () => {
  await app.inject({ url: '/no-such-path-xyz' });
  await app.inject({ url: '/api/v1/auth/no-such-path-xyz' });
  await app.inject({ method: 'DELETE', url: '/api/v1/auth/me' });
  const text = await metricsText();
  assert.match(text, /method="GET",route="unmatched",status="404"/);
  assert.match(text, /method="DELETE",route="unmatched",status="404"/);
  assert.doesNotMatch(text, /no-such-path-xyz/);
});
