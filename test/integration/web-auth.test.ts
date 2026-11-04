import { describe, test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// These tests only exercise the auth/scope *guard* layer: every case below is
// rejected (401/403) inside the preHandler hook, before any route handler
// runs — so no real Postgres/Redis I/O happens for the actual assertions.
// buildWebApp()/assertWebSecrets() still read these env vars at boot time,
// so they need *some* well-formed value even though nothing connects.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Guard = 'read' | 'write';

// ---------------------------------------------------------------------------
// Endpoint inventory — one row per route registered under requireReadHook /
// requireWriteHook after the 1a restructure (apps/api/src/domain/web/routes/
// *.ts). Kept in sync manually; a route missing here or a wrong `guard`
// silently defeats the whole point of this file.
// ---------------------------------------------------------------------------
const GUARDED_ENDPOINTS: Array<{ method: HttpMethod; path: string; guard: Guard }> = [
  // analytics.ts
  { method: 'GET', path: '/api/v1/analytics/completions', guard: 'read' },
  // api-keys.ts
  { method: 'GET', path: '/api/v1/api-keys', guard: 'read' },
  { method: 'POST', path: '/api/v1/api-keys', guard: 'write' },
  { method: 'POST', path: '/api/v1/api-keys/k1/revoke', guard: 'write' },
  // deliveries.ts
  { method: 'GET', path: '/api/v1/deliveries', guard: 'read' },
  // holidays.ts
  { method: 'GET', path: '/api/v1/holidays', guard: 'read' },
  { method: 'POST', path: '/api/v1/holidays', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/holidays/2026-01-01', guard: 'write' },
  // leaves.ts
  { method: 'GET', path: '/api/v1/leaves', guard: 'read' },
  { method: 'POST', path: '/api/v1/leaves', guard: 'write' },
  { method: 'POST', path: '/api/v1/leaves/1/cancel', guard: 'write' },
  // notifications.ts
  { method: 'POST', path: '/api/v1/notifications', guard: 'write' },
  { method: 'GET', path: '/api/v1/notifications/n1', guard: 'read' },
  { method: 'GET', path: '/api/v1/notifications', guard: 'read' },
  // ops.ts
  { method: 'GET', path: '/api/v1/schedule/today', guard: 'read' },
  { method: 'GET', path: '/api/v1/audit-logs', guard: 'read' },
  { method: 'GET', path: '/api/v1/overview', guard: 'read' },
  { method: 'GET', path: '/api/v1/ops/reachout-blocks', guard: 'read' },
  { method: 'DELETE', path: '/api/v1/ops/reachout-blocks/62800000000', guard: 'write' },
  { method: 'GET', path: '/api/v1/status', guard: 'read' },
  // reminders.ts
  { method: 'GET', path: '/api/v1/reminders', guard: 'read' },
  { method: 'GET', path: '/api/v1/reminders/r1', guard: 'read' },
  { method: 'POST', path: '/api/v1/reminders', guard: 'write' },
  { method: 'PATCH', path: '/api/v1/reminders/r1', guard: 'write' },
  { method: 'PATCH', path: '/api/v1/reminders/r1/active', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/reminders/r1', guard: 'write' },
  { method: 'GET', path: '/api/v1/reminders/r1/participants', guard: 'read' },
  { method: 'POST', path: '/api/v1/reminders/r1/participants', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/reminders/r1/participants/62800000000', guard: 'write' },
  { method: 'POST', path: '/api/v1/reminders/r1/test', guard: 'write' },
  // teams.ts
  { method: 'GET', path: '/api/v1/teams', guard: 'read' },
  { method: 'GET', path: '/api/v1/teams/t1', guard: 'read' },
  { method: 'POST', path: '/api/v1/teams', guard: 'write' },
  { method: 'PATCH', path: '/api/v1/teams/t1', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/teams/t1', guard: 'write' },
  { method: 'GET', path: '/api/v1/teams/t1/members', guard: 'read' },
  { method: 'POST', path: '/api/v1/teams/t1/members', guard: 'write' },
  { method: 'PUT', path: '/api/v1/teams/t1/members', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/teams/t1/members/62800000000', guard: 'write' },
  // users.ts
  { method: 'GET', path: '/api/v1/users', guard: 'read' },
  { method: 'POST', path: '/api/v1/users', guard: 'write' },
  { method: 'PATCH', path: '/api/v1/users/62800000000', guard: 'write' },
  { method: 'DELETE', path: '/api/v1/users/62800000000', guard: 'write' },
  { method: 'POST', path: '/api/v1/users/bulk', guard: 'write' },
];

// Excluded from the read/write hook grouping on purpose — both call
// requireAuth() directly with bespoke semantics (see final report). Still
// must 401 without credentials, so covered separately here.
const REQUIRE_AUTH_ENDPOINTS: Array<{ method: HttpMethod; path: string }> = [
  { method: 'GET', path: '/api/v1/auth/me' },
  { method: 'GET', path: '/api/v1/wa/qr' },
];

const PUBLIC_ENDPOINTS: Array<{ method: HttpMethod; path: string; payload?: unknown }> = [
  { method: 'POST', path: '/api/v1/auth/login', payload: {} },
  { method: 'POST', path: '/api/v1/auth/refresh' },
  { method: 'POST', path: '/api/v1/auth/logout' },
];

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

describe('guarded /api/v1 routes reject requests without cookie/api key (401)', () => {
  for (const ep of GUARDED_ENDPOINTS) {
    test(`${ep.method} ${ep.path} [${ep.guard}] -> 401`, async () => {
      const res = await app.inject({ method: ep.method, url: ep.path });
      // Also catches double-prefixed routes (/api/v1/api/v1/...): those 404, not 401.
      assert.equal(res.statusCode, 401, `expected 401, got ${res.statusCode} (body: ${res.body})`);
      assert.equal(res.json().error, 'unauthorized');
    });
  }

  for (const ep of REQUIRE_AUTH_ENDPOINTS) {
    test(`${ep.method} ${ep.path} (requireAuth, not grouped) -> 401`, async () => {
      const res = await app.inject({ method: ep.method, url: ep.path });
      assert.equal(res.statusCode, 401, `expected 401, got ${res.statusCode} (body: ${res.body})`);
    });
  }
});

describe('public /api/v1/auth/* routes are reachable without auth', () => {
  for (const ep of PUBLIC_ENDPOINTS) {
    test(`${ep.method} ${ep.path} is not blocked by the auth guard`, async () => {
      const res = await app.inject({ method: ep.method, url: ep.path, payload: ep.payload });
      // May legitimately be 400/401 for bad credentials, but must not be the
      // guard's generic 'unauthorized' rejection.
      const body = res.json() as { error?: string };
      assert.notEqual(body.error, 'unauthorized', `should reach the handler, not the guard; got ${res.statusCode} ${res.body}`);
    });
  }
});

describe('write endpoints reject a read-scope API key (403)', () => {
  const READ_KEY_RAW = 'nrk_readonly_test_key_0000000000000000';

  beforeAll(() => {
    // Guard-only test: stub the one Prisma call requireAuth() makes to
    // resolve an API key, so this never touches a real database.
    const prisma = getPrisma() as unknown as {
      apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    };
    prisma.apiKey.findMany = async () => [
      { id: 'test-read-key', keyHash: hashApiKey(READ_KEY_RAW), scopes: ['read'], name: 'read-only test key' },
    ];
  });

  for (const ep of GUARDED_ENDPOINTS.filter((e) => e.guard === 'write')) {
    test(`${ep.method} ${ep.path} -> 403 with read-scope api key`, async () => {
      const res = await app.inject({
        method: ep.method,
        url: ep.path,
        headers: { 'x-api-key': READ_KEY_RAW },
      });
      assert.equal(res.statusCode, 403, `expected 403, got ${res.statusCode} (body: ${res.body})`);
      assert.equal(res.json().error, 'forbidden');
    });
  }
});
