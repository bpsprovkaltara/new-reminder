import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// Phase 3 contract test (per spec §5): verifies GET /api/v1/notifications and
// GET /api/v1/notifications/:id emit only camelCase DTO keys and that an
// upstream-introduced extra prisma column (simulated on the findMany mock) is
// stripped at the wire boundary. Unlike deliveries, `mapNotificationOut`
// already picks fields manually so the mapper is the primary guard; the
// response schema's `additionalProperties: false` provides the secondary strip.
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

const READ_KEY_RAW = 'nrk_notifications_contract_read_zzzz';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();

  const prisma = getPrisma() as unknown as {
    apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    notification: {
      findMany: (args: unknown) => Promise<unknown[]>;
      findUnique: (args: unknown) => Promise<unknown | null>;
    };
  };

  prisma.apiKey.findMany = async () => [
    {
      id: 'contract-read-key',
      keyHash: hashApiKey(READ_KEY_RAW),
      scopes: ['read'],
      name: 'contract test key',
    },
  ];

  const baseRow = {
    id: 'notif-1',
    phone: '6281',
    message: 'Halo',
    status: 'QUEUED',
    lastError: null,
    sentAt: null,
    idempotencyKey: null,
    callbackUrl: null,
    callbackStatus: null,
    callbackAttempts: 0,
    callbackedAt: null,
    createdByApiKeyId: 'contract-read-key',
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
    updatedAt: new Date('2026-08-14T00:01:00.000Z'),
  };

  prisma.notification.findMany = async () => [
    { ...baseRow, upstreamDiagnosticFlag: 'must not leak' },
  ];

  prisma.notification.findUnique = async () => ({
    ...baseRow,
    upstreamDiagnosticFlag: 'must not leak on detail endpoint either',
  });
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

function assertNoSnakeCase(obj: Record<string, unknown>, label: string): void {
  for (const key of Object.keys(obj)) {
    assert.ok(!/[a-z]_[a-z]/.test(key), `snake_case key leaked on ${label}: ${key}`);
  }
}

test('GET /api/v1/notifications emits only the declared Notification DTO keys', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/notifications',
    headers: { 'x-api-key': READ_KEY_RAW },
  });

  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode}: ${res.body}`);
  const body = res.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null };

  assert.ok(Array.isArray(body.items) && body.items.length === 1);
  const row = body.items[0]!;

  assert.equal(row.id, 'notif-1');
  assert.equal(row.phone, '6281');
  assert.equal(row.message, 'Halo');
  assert.equal(row.status, 'QUEUED');
  assert.equal(row.lastError, null);
  assert.equal(row.sentAt, null);
  assert.equal(row.idempotencyKey, null);
  assert.equal(row.callbackUrl, null);
  assert.equal(row.callbackStatus, null);
  assert.equal(row.callbackAttempts, 0);
  assert.equal(row.callbackedAt, null);
  assert.equal(row.createdAt, '2026-08-14T00:00:00.000Z');
  assert.equal(row.updatedAt, '2026-08-14T00:01:00.000Z');

  assert.equal(
    'upstreamDiagnosticFlag' in row,
    false,
    'upstream undeclared column leaked through additionalProperties:false response schema',
  );

  assertNoSnakeCase(row, 'notification item');
});

test('GET /api/v1/notifications/:id emits only the declared Notification DTO keys', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/notifications/notif-1',
    headers: { 'x-api-key': READ_KEY_RAW },
  });

  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode}: ${res.body}`);
  const body = res.json() as { notification: Record<string, unknown> };

  assert.equal(body.notification.id, 'notif-1');
  assert.equal(body.notification.phone, '6281');
  assert.equal(body.notification.status, 'QUEUED');
  assert.equal(body.notification.createdAt, '2026-08-14T00:00:00.000Z');

  assert.equal(
    'upstreamDiagnosticFlag' in body.notification,
    false,
    'upstream undeclared column leaked on detail endpoint',
  );

  assertNoSnakeCase(body.notification, 'notification detail');
});