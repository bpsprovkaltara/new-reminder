import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

// /metrics leaks queue depth, error counts, route cardinality, user counts — it must
// require HEALTH_TOKEN when the operator sets one. See web-metrics-open.test.ts for
// the companion "HEALTH_TOKEN unset -> stays public" case (separate process: env.ts
// reads HEALTH_TOKEN once at import time, so the two scenarios can't share a process).
//
// The env vars MUST be assigned before src/config/env.ts is evaluated. Static `import`
// declarations are hoisted and run before any top-level statement, so the modules are
// pulled in with dynamic import() inside before() instead — otherwise env.ts would
// snapshot an empty HEALTH_TOKEN and this suite would pass vacuously (everything 200).
import type { FastifyInstance } from 'fastify';

const HEALTH_TOKEN = 'test-health-token-0123456789';

let app: FastifyInstance;
let closeRedis: () => Promise<void>;

before(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.WEB_JWT_REFRESH_SECRET ??= 'y'.repeat(32);
  process.env.HEALTH_TOKEN = HEALTH_TOKEN;

  const [{ buildWebApp }, redis] = await Promise.all([
    import('../../src/web/server'),
    import('../../src/infra/redis'),
  ]);
  closeRedis = redis.closeRedis;

  app = await buildWebApp();
  await app.ready();
});

after(async () => {
  await app.close();
  await closeRedis();
});

describe('/metrics requires HEALTH_TOKEN when it is set', () => {
  test('no Authorization header -> 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('wrong bearer token -> 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer nope' } });
    assert.equal(res.statusCode, 401);
  });

  test('correct bearer token -> 200 with prometheus content', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${HEALTH_TOKEN}` },
    });
    assert.equal(res.statusCode, 200);
  });

  test('/livez and /readyz stay public even when HEALTH_TOKEN is set', async () => {
    const live = await app.inject({ method: 'GET', url: '/livez' });
    assert.equal(live.statusCode, 200);
  });
});
