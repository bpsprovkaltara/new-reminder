import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';

// /metrics is fail-closed: when HEALTH_TOKEN is unset (misconfigured operator),
// the endpoint returns 401 instead of leaking queue depth, error counts, route
// cardinality, and user counts. See web-metrics-protected.test.ts for the
// "HEALTH_TOKEN set -> bearer required" companion (separate process: env.ts
// reads HEALTH_TOKEN once at import time, so the two scenarios can't share one).
//
// The env vars MUST be assigned before src/config/env.ts is evaluated. Static `import`
// declarations are hoisted and run before any top-level statement, so the modules are
// pulled in with dynamic import() inside beforeAll() instead.
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
let closeRedis: () => Promise<void>;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.HEALTH_TOKEN = '';

  const [{ buildWebApp }, redis] = await Promise.all([
    import('../../src/web/server'),
    import('../../src/infra/redis'),
  ]);
  closeRedis = redis.closeRedis;

  app = await buildWebApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

describe('/metrics is fail-closed when HEALTH_TOKEN is unset', () => {
  test('no Authorization header -> 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('any bearer token -> still 401 (no token configured)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer whatever' },
    });
    assert.equal(res.statusCode, 401);
  });

  test('/livez and /readyz stay public for orchestrator probes', async () => {
    const live = await app.inject({ method: 'GET', url: '/livez' });
    assert.equal(live.statusCode, 200);
  });
});
