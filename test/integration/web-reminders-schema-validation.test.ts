import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// Tahap 1b: JSON Schema validation on write endpoints. These tests exercise
// POST /api/v1/reminders specifically because `time` is the field the plan
// calls out as most dangerous (it goes straight into scheduler.ts's minute
// match with zero prior validation). The two things that must hold:
//   1. A malformed `time` is now rejected (this is the whole point).
//   2. Fields with an existing dedicated error code (missing_fields) must
//      keep returning that code, not `validation_error` — the schema must
//      NOT declare them `required`, or the public API contract breaks.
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

const WRITE_KEY_RAW = 'nrk_schema_test_write_key_000000000000';

let app: FastifyInstance;
let upsertCalls: unknown[] = [];

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();

  const prisma = getPrisma() as unknown as {
    apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { upsert: (args: unknown) => Promise<unknown> };
    adminAuditLog: { create: (args: unknown) => Promise<unknown> };
  };

  prisma.apiKey.findMany = async () => [
    { id: 'test-write-key', keyHash: hashApiKey(WRITE_KEY_RAW), scopes: ['write'], name: 'write test key' },
  ];

  // Only reached once schema validation has already passed the request through,
  // so a successful upsert call is itself proof the pattern didn't over-reject.
  prisma.reminderDefinition.upsert = async (args) => {
    upsertCalls.push(args);
    return {};
  };
  prisma.adminAuditLog.create = async () => ({});
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

function post(payload: unknown) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/reminders',
    headers: { 'x-api-key': WRITE_KEY_RAW },
    payload,
  });
}

const basePayload = {
  id: 'r-schema-test',
  title: 'Schema test reminder',
  messageTemplate: 'hi {name}',
};

test('malformed time is rejected with 400 validation_error', async () => {
  const res = await post({ ...basePayload, time: '9:5', days: [1, 2, 3] });
  assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'validation_error');
});

test('time "24:00" (out of range hour) is rejected with 400 validation_error', async () => {
  const res = await post({ ...basePayload, time: '24:00', days: [1, 2, 3] });
  assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'validation_error');
});

test('well-formed HH:MM time is accepted (pattern is not overly strict)', async () => {
  const res = await post({ ...basePayload, id: 'r-schema-valid-time', time: '08:00', days: [1, 2, 3] });
  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().ok, true);
});

test('days is accepted as a JSON array', async () => {
  const res = await post({ ...basePayload, id: 'r-schema-days-array', time: '09:15', days: [0, 6] });
  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode} (body: ${res.body})`);
});

test('days is accepted as a pre-stringified JSON string (handler\'s other supported shape)', async () => {
  const res = await post({ ...basePayload, id: 'r-schema-days-string', time: '09:30', days: '[1,2,3,4,5]' });
  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode} (body: ${res.body})`);
});

test('days with an out-of-range weekday integer is rejected with 400 validation_error', async () => {
  const res = await post({ ...basePayload, id: 'r-schema-days-oor', time: '09:45', days: [7] });
  assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'validation_error');
});

test('a missing required field still gets the handler\'s missing_fields, not validation_error', async () => {
  // `title` omitted entirely; time/days are well-formed so schema itself has nothing to
  // object to — this is the case that proves `required` was NOT added to the schema.
  const res = await post({ id: 'r-schema-missing', time: '10:00', days: [1], messageTemplate: 'x' });
  assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'missing_fields');
});

test('an unrecognized extra field does not get the request rejected', async () => {
  const res = await post({
    ...basePayload,
    id: 'r-schema-extra-field',
    time: '11:00',
    days: [1],
    some_field_no_integrator_has_told_us_about: 'still fine',
  });
  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode} (body: ${res.body})`);
});

test('the retired Teams endpoint returns 404', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/v1/teams' });
  assert.equal(res.statusCode, 404);
});

test('the removed "team" target is rejected, never silently stored as all_active', async () => {
  const before = upsertCalls.length;
  const res = await post({ ...basePayload, id: 'r-schema-team-target', time: '11:30', days: [1], target: 'team' });
  assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'validation_error');
  assert.equal(upsertCalls.length, before, 'a rejected request must not reach the upsert');
});

test('an unauthenticated request with no body at all still gets 401, not 400 from the schema', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/v1/reminders' });
  assert.equal(res.statusCode, 401, `expected 401, got ${res.statusCode} (body: ${res.body})`);
  assert.equal(res.json().error, 'unauthorized');
});

test('all accepted payloads actually reached the handler (upsert called, not short-circuited)', () => {
  assert.equal(upsertCalls.length, 4, `expected 4 successful upserts (valid-time, days-array, days-string, extra-field), got ${upsertCalls.length}`);
});
