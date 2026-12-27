import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

// What the scheduler and worker roles serve. /wa/qr returns the pairing code (a
// credential), so it sits behind HEALTH_TOKEN and only the session owner has it.
const HEALTH_TOKEN = vi.hoisted(() => (process.env.HEALTH_TOKEN = 'test-health-token-wa-qr-0123456789'));

import { createHealthHandler } from '../../apps/server/src/health-handler';
import { disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { createInject, type Inject } from '../support/http-client';

let worker: Inject;
let scheduler: Inject;
const headers = { authorization: `Bearer ${HEALTH_TOKEN}` };

beforeAll(() => {
  worker = createInject(createHealthHandler({ ownsWhatsapp: true }));
  scheduler = createInject(createHealthHandler({ ownsWhatsapp: false }));
});

afterAll(async () => {
  await closeRedis();
  await disconnectPrisma();
});

describe('/wa/qr', () => {
  test('tanpa token → 401', async () => {
    assert.equal((await worker({ url: '/wa/qr' })).statusCode, 401);
  });

  test('dengan token → payload QR, tidak di-cache', async () => {
    const res = await worker({ url: '/wa/qr', headers });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = res.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['connected', 'dataUrl', 'generatedAt', 'pairing', 'qr']);
    assert.equal(body.connected, false);
  });

  test('scheduler tidak punya sesi WhatsApp → 404', async () => {
    const res = await scheduler({ url: '/wa/qr', headers });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: 'not_found' });
  });
});

test('health terbuka; metrics dan status WhatsApp butuh token', async () => {
  for (const url of ['/livez', '/readyz', '/health']) assert.equal((await scheduler({ url })).statusCode, 200, url);
  for (const url of ['/metrics', '/wa/status']) {
    assert.equal((await scheduler({ url })).statusCode, 401, url);
    assert.equal((await scheduler({ url, headers })).statusCode, 200, url);
  }
});

test('path atau method lain → 404 JSON', async () => {
  for (const request of [{ url: '/' }, { url: '/api/v1/users' }, { url: '/livez', method: 'POST' }]) {
    const res = await scheduler(request);
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: 'not_found' });
  }
});
