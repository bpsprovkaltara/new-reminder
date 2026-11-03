import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// Phase 1 contract test (per spec §5): verifies GET /api/v1/deliveries emits
// only camelCase DTO keys and that an upstream-introduced extra prisma column
// (simulated by a findMany mock that returns an undeclared key) is stripped at
// the wire boundary by the `additionalProperties: false` response schema.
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

const READ_KEY_RAW = 'nrk_deliveries_contract_read_key_yyyyy';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();

  const prisma = getPrisma() as unknown as {
    apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDelivery: { findMany: (args: unknown) => Promise<unknown[]> };
  };

  prisma.apiKey.findMany = async () => [
    {
      id: 'contract-read-key',
      keyHash: hashApiKey(READ_KEY_RAW),
      scopes: ['read'],
      name: 'contract test key',
    },
  ];

  // Simulate a developer adding a new column upstream (e.g. internalNotes that is
  // NOT part of the Delivery DTO). Without the response schema's
  // `additionalProperties: false`, this key would leak to the client via the
  // spread-based `mapDeliveryOut`. The schema must strip it at the wire.
  prisma.reminderDelivery.findMany = async () => [
    {
      id: 'del-1',
      phone: '6281',
      date: '2026-08-14',
      reminderId: 'pagi',
      kind: 'INITIAL',
      followupSeq: null,
      slotTime: '07:25',
      status: 'SENT',
      bullJobId: 'bull-1',
      lastError: null,
      skipReason: null,
      sentAt: new Date('2026-08-14T00:00:00.000Z'),
      createdAt: new Date('2026-08-14T00:00:00.000Z'),
      updatedAt: new Date('2026-08-14T00:01:00.000Z'),
      // Undeclared upstream column that must NOT reach the client:
      upstreamInternalNotes: 'this should never be sent over the wire',
    },
  ];
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

test('GET /api/v1/deliveries emits only the declared DTO keys (no snake_case, no upstream leaks)', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/deliveries?take=50',
    headers: { 'x-api-key': READ_KEY_RAW },
  });

  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode}: ${res.body}`);
  const body = res.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null };
  assert.ok(Array.isArray(body.items) && body.items.length === 1, 'mock should have produced exactly one delivery row');

  const row = body.items[0]!;

  // DTO field shape (camelCase keys present, expected values).
  assert.equal(row.id, 'del-1');
  assert.equal(row.phone, '6281');
  assert.equal(row.date, '2026-08-14');
  assert.equal(row.reminderId, 'pagi');
  assert.equal(row.kind, 'INITIAL');
  assert.equal(row.followupSeq, null);
  assert.equal(row.slotTime, '07:25');
  assert.equal(row.status, 'SENT');
  assert.equal(row.bullJobId, 'bull-1');
  assert.equal(row.lastError, null);
  assert.equal(row.skipReason, null);
  assert.equal(row.sentAt, '2026-08-14T00:00:00.000Z');
  assert.equal(row.createdAt, '2026-08-14T00:00:00.000Z');
  assert.equal(row.updatedAt, '2026-08-14T00:01:00.000Z');

  // Hard contract: upstream additions must not leak through the schema strip.
  assert.equal(
    'upstreamInternalNotes' in row,
    false,
    'upstream undeclared column leaked through additionalProperties:false response schema',
  );

  // No snake_case keys on any top-level field of the response envelope or item.
  for (const key of Object.keys(row)) {
    assert.ok(!/[a-z]_[a-z]/.test(key), `snake_case key leaked in delivery item: ${key}`);
  }
});