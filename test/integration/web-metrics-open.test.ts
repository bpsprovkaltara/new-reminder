import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

// Companion to web-metrics-protected.test.ts: with HEALTH_TOKEN unset (the default
// for dev/compose that never set it), /metrics must stay open — this is a distinct
// process because env.ts reads HEALTH_TOKEN once at import time.
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.WEB_JWT_REFRESH_SECRET = process.env.WEB_JWT_REFRESH_SECRET ?? 'y'.repeat(32);
process.env.HEALTH_TOKEN = '';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { closeRedis } from '../../src/infra/redis';

let app: FastifyInstance;

before(async () => {
  app = await buildWebApp();
  await app.ready();
});

after(async () => {
  await app.close();
  await closeRedis();
});

test('/metrics stays open without any Authorization header when HEALTH_TOKEN is empty', async () => {
  const res = await app.inject({ method: 'GET', url: '/metrics' });
  assert.equal(res.statusCode, 200);
});
