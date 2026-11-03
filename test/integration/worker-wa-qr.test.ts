import { test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';

// The worker's /wa/qr returns the pairing code (a credential), so it sits behind HEALTH_TOKEN.
// Dynamic imports so env.ts snapshots HEALTH_TOKEN set below.
import Fastify, { type FastifyInstance } from 'fastify';

const HEALTH_TOKEN = 'test-health-token-wa-qr-0123456789';

let app: FastifyInstance;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  process.env.HEALTH_TOKEN = HEALTH_TOKEN;

  const { registerWaQrRoute } = await import('../../src/web/routes/health');
  app = Fastify();
  await registerWaQrRoute(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

test('tanpa token → 401', async () => {
  const res = await app.inject({ method: 'GET', url: '/wa/qr' });
  assert.equal(res.statusCode, 401);
});

test('dengan token → payload QR, tidak di-cache', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/wa/qr',
    headers: { authorization: `Bearer ${HEALTH_TOKEN}` },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = res.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['connected', 'dataUrl', 'generatedAt', 'pairing', 'qr']);
  assert.equal(body.connected, false);
});
