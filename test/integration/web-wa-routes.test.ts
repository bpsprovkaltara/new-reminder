import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import { buildWebApp, type WebApp } from './support/web-app';
import { env } from '../../src/config/env';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const KEY_READ = `nrk_wa_routes_r_${RUN}_000000000000000`;
const KEY_WRITE = `nrk_wa_routes_w_${RUN}_000000000000000`;
const ADMIN_ID = `web-wa-routes-admin-${RUN}`;
const CSRF = `csrf-wa-routes-${RUN}`;

let keyReadId: string;
let keyWriteId: string;
const previousRole = env.REMINDER_ROLE;

describe('/api/v1/wa routes (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: `wa-routes-${RUN}@test.local` } });
    env.REMINDER_ROLE = 'all';
    waTest.setIsReady(false);
    app = await buildWebApp();
    const prisma = getPrisma();
    const r = await prisma.apiKey.create({
      data: { name: 'wa-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read', 'write'] },
    });
    const w = await prisma.apiKey.create({
      data: { name: 'wa-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    keyReadId = r.id;
    keyWriteId = w.id;
  });

  afterEach(() => {
    waTest.setIsReady(false);
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    env.REMINDER_ROLE = previousRole;
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyReadId, keyWriteId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, `wa-routes-${RUN}@test.local`),
      [COOKIE_CSRF]: CSRF,
    };
  }

  test('GET /wa/status -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/wa/status' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /wa/status -> 403 with API key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/status',
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('GET /wa/status -> 200 admin snapshot when session not ready', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/status',
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { state: string; isReady: boolean };
    assert.equal(body.isReady, false);
    assert.ok(typeof body.state === 'string');
  });

  test('GET /wa/status reflects setIsReady stub', async () => {
    waTest.setIsReady(true);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/status',
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { state: string; isReady: boolean };
    assert.equal(body.isReady, true);
    assert.equal(body.state, 'ready');
  });

  test('GET /wa/qr -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/wa/qr' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /wa/qr -> 403 with API key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/qr',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('GET /wa/qr -> 200 admin disconnected payload', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/qr',
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { connected: boolean; qr: unknown; pairing: { enabled: boolean } };
    assert.equal(body.connected, false);
    assert.ok(body.pairing && typeof body.pairing.enabled === 'boolean');
  });

  test('GET /wa/status proxies a 200 worker snapshot when role is web', async () => {
    env.REMINDER_ROLE = 'web';
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ state: 'ready', isReady: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/wa/status',
        cookies: adminCookies(),
      });
      assert.equal(res.statusCode, 200, res.body);
      const body = res.json() as { state: string; isReady: boolean };
      assert.equal(body.state, 'ready');
      assert.equal(body.isReady, true);
    } finally {
      globalThis.fetch = original;
      env.REMINDER_ROLE = 'all';
    }
  });

  test('GET /wa/status -> 502 when the worker status proxy is not ok', async () => {
    env.REMINDER_ROLE = 'web';
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('nope', { status: 503 })) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/wa/status',
        cookies: adminCookies(),
      });
      assert.equal(res.statusCode, 502);
      assert.equal(res.json().error, 'worker_status_unavailable');
    } finally {
      globalThis.fetch = original;
      env.REMINDER_ROLE = 'all';
    }
  });

  test('GET /wa/qr proxies worker payload when role is web', async () => {
    env.REMINDER_ROLE = 'web';
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          connected: true,
          qr: 'qr-data',
          dataUrl: 'data:image/png;base64,xx',
          generatedAt: '2026-11-25T00:00:00.000Z',
          pairing: {
            enabled: true,
            phone: '6281111111111',
            code: 'AB-CD',
            generatedAt: '2026-11-25T00:00:00.000Z',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/wa/qr',
        cookies: adminCookies(),
      });
      assert.equal(res.statusCode, 200, res.body);
      const body = res.json() as {
        connected: boolean;
        qr: string;
        pairing: { enabled: boolean; code: string };
      };
      assert.equal(body.connected, true);
      assert.equal(body.qr, 'qr-data');
      assert.equal(body.pairing.enabled, true);
      assert.equal(body.pairing.code, 'AB-CD');
    } finally {
      globalThis.fetch = original;
      env.REMINDER_ROLE = 'all';
    }
  });
});