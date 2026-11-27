import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { getCurrentDate } from '../../src/config/time';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_READ = `nrk_ops_routes_r_${RUN}_000000000000000`;
const KEY_WRITE = `nrk_ops_routes_w_${RUN}_000000000000000`;
const ADMIN_ID = `web-ops-routes-admin-${RUN}`;
const CSRF = `csrf-ops-routes-${RUN}`;

const blockedPhones: string[] = [];
let keyReadId: string;
let keyWriteId: string;

describe('/api/v1/ops routes (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const prisma = getPrisma();
    const r = await prisma.apiKey.create({
      data: { name: 'ops-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    const w = await prisma.apiKey.create({
      data: { name: 'ops-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    keyReadId = r.id;
    keyWriteId = w.id;
  });

  afterEach(async () => {
    for (const phone of blockedPhones.splice(0)) {
      await clearReachOut(phone);
      await getPrisma().adminAuditLog.deleteMany({ where: { targetId: phone } });
    }
    await getPrisma().adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
  });

  afterAll(async () => {
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyReadId, keyWriteId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, `ops-routes-${RUN}@test.local`),
      [COOKIE_CSRF]: CSRF,
    };
  }

  test('GET /schedule/today -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/schedule/today' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /schedule/today -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/schedule/today', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { date: string; reminders: unknown[] };
    assert.ok(body.date && Array.isArray(body.reminders));
  });

  test('GET /audit-logs -> 403 with API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/audit-logs', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('GET /audit-logs -> 200 admin session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/audit-logs', cookies: adminCookies() });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().logs));
  });

  test('GET /overview -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/overview', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { date: string; stats: unknown; ops: unknown };
    assert.ok(body.date && body.stats && body.ops);
  });

  test('GET /ops/queues -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/ops/queues', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    assert.ok(res.json().queues);
  });

  test('GET /ops/reachout-blocks -> 403 with API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/ops/reachout-blocks', headers: { 'x-api-key': KEY_WRITE } });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('GET /ops/reachout-blocks lists active block', async () => {
    const phone = uniquePhone();
    blockedPhones.push(phone);
    await blockReachOut(phone, 120_000);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/reachout-blocks',
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 200);
    const blocks = (res.json() as { blocks: Array<{ phone: string }> }).blocks;
    assert.ok(blocks.some((b) => b.phone === phone));
  });

  test('GET /status -> 200 (worker unreachable fallback)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/status', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { whatsapp: string };
    assert.ok(typeof body.whatsapp === 'string');
  });

  test('GET /status maps an empty worker health payload to defaults', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: { 'x-api-key': KEY_READ },
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), {
        whatsapp: 'unknown',
        reconnectAttempts: 0,
        adminPhone: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  test('GET /status maps a filled worker health payload', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          whatsapp: 'connected',
          reconnectAttempts: 2,
          adminPhone: '6281111111111',
          pairing: {
            enabled: true,
            phone: '6281111111111',
            code: '12-34',
            generatedAt: '2026-11-25T00:00:00.000Z',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: { 'x-api-key': KEY_READ },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        whatsapp: string;
        reconnectAttempts: number;
        pairing: { enabled: boolean; code: string };
      };
      assert.equal(body.whatsapp, 'connected');
      assert.equal(body.reconnectAttempts, 2);
      assert.equal(body.pairing.enabled, true);
      assert.equal(body.pairing.code, '12-34');
    } finally {
      globalThis.fetch = original;
    }
  });

  test('GET /analytics/completions -> 200 with null rate when nothing sent', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/completions',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      date: string;
      sent: number;
      completed: number;
      completionRate: number | null;
      byReminder: unknown[];
    };
    assert.match(body.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof body.sent, 'number');
    assert.equal(typeof body.completed, 'number');
    assert.ok(Array.isArray(body.byReminder));
    if (body.sent === 0) assert.equal(body.completionRate, null);
  });

  test('GET /analytics/completions reports a rate when SENT deliveries exist today', async () => {
    const phone = uniquePhone();
    blockedPhones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Analytics User', 'user');
    const date = getCurrentDate();
    await getPrisma().reminderDelivery.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        kind: 'INITIAL',
        slotTime: '07:30',
        status: 'SENT',
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/completions',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { sent: number; completionRate: number | null };
    assert.ok(body.sent >= 1);
    assert.equal(typeof body.completionRate, 'number');
    await getPrisma().reminderDelivery.deleteMany({ where: { phone, date } });
    await getPrisma().user.deleteMany({ where: { phone } });
  });

  test('DELETE /ops/reachout-blocks/:phone -> 403 without CSRF', async () => {
    const phone = uniquePhone();
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/ops/reachout-blocks/${phone}`,
      cookies: adminCookies(),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('DELETE /ops/reachout-blocks/:phone -> 403 with API key', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/ops/reachout-blocks/${uniquePhone()}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('DELETE /ops/reachout-blocks/:phone -> 400 phone_required for blank', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/ops/reachout-blocks/%20',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_required');
  });

  test('DELETE /ops/reachout-blocks/:phone clears block and reachout_block_clear audit', async () => {
    const phone = uniquePhone();
    blockedPhones.push(phone);
    await blockReachOut(phone, 120_000);
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/ops/reachout-blocks/${phone}`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'reachout_block_clear' },
    });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    blockedPhones.splice(blockedPhones.indexOf(phone), 1);
    assert.equal(await import('../../src/infra/reachout-suppression').then((m) => m.isReachOutBlocked(phone)), false);
  });
});