import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';

// Baseline hardening headers (audit A9): API/health responses get a deny-all
// CSP; every response (including the static SPA) gets frame-ancestors 'none'.
// HSTS is only sent when cookie-secure mode is on (i.e. HTTPS deployments).
// Dynamic imports so env vars are snapshotted correctly by env.ts.
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
let closeRedis: () => Promise<void>;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.NODE_ENV = 'production';
  process.env.WEB_COOKIE_SECURE = '';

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

describe('baseline security headers', () => {
  test('health endpoints carry deny-all CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/livez' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  });

  test('API responses carry deny-all CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/notifications' });
    assert.equal(res.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
  });

  test('production mode sends HSTS', async () => {
    const res = await app.inject({ method: 'GET', url: '/livez' });
    assert.equal(res.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  });
});
