import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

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

const READ_KEY_RAW = 'nrk_reminders_test_key_00000000000000';

let app: FastifyInstance;
let groupByCalls = 0;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();

  const prisma = getPrisma() as unknown as {
    apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderDefinition: { findMany: (args: unknown) => Promise<unknown[]> };
    reminderParticipant: { groupBy: (args: unknown) => Promise<unknown[]> };
  };

  prisma.apiKey.findMany = async () => [
    { id: 'test-read-key', keyHash: hashApiKey(READ_KEY_RAW), scopes: ['read'], name: 'read-only test key' },
  ];

  prisma.reminderDefinition.findMany = async () => [
    { id: 'r-all', title: 'All active', time: '08:00', days: [1, 2, 3], messageTemplate: 'hi', target: 'all_active', teamId: null, maxFollowups: 1, isActive: true },
    { id: 'r-custom-1', title: 'Custom with participants', time: '08:00', days: [1], messageTemplate: 'hi', target: 'custom', teamId: null, maxFollowups: 1, isActive: true },
    { id: 'r-custom-2', title: 'Custom without participants', time: '09:00', days: [1], messageTemplate: 'hi', target: 'custom', teamId: null, maxFollowups: 1, isActive: true },
  ];

  // Single aggregate call for the whole batch of custom-target ids — this is what
  // replaces the old per-row `countReminderParticipants(d.id)` loop (N+1). r-custom-2
  // is deliberately absent from the result to prove the "no participants -> 0" path.
  prisma.reminderParticipant.groupBy = async () => {
    groupByCalls += 1;
    return [{ reminderId: 'r-custom-1', _count: { reminderId: 3 } }];
  };
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

test('GET /reminders keeps participantCount identical to the old per-row query, using one aggregate call', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/reminders',
    headers: { 'x-api-key': READ_KEY_RAW },
  });

  assert.equal(res.statusCode, 200);
  const body = res.json() as { reminders: Array<{ id: string; target: string; participantCount?: number }> };
  const byId = Object.fromEntries(body.reminders.map((r) => [r.id, r]));

  assert.equal(byId['r-all']!.participantCount, undefined, 'non-custom target must keep participantCount undefined');
  assert.equal(byId['r-custom-1']!.participantCount, 3);
  assert.equal(byId['r-custom-2']!.participantCount, 0, 'custom target with no rows must still be 0, not undefined');
  assert.equal(groupByCalls, 1, 'must issue exactly one aggregate query, not one per reminder (N+1)');
});
