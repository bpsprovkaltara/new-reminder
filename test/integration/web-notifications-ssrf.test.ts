import { test, beforeAll, afterAll, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
// The service imports `lookup` from node:dns/promises: spy on that module (real lookup unless a test overrides it).
vi.mock('node:dns/promises', { spy: true });

// Audit A3: the SSRF guard must run at REQUEST time too, not only inside the
// webhook worker. A callbackUrl pointing at loopback/private/link-local/
// metadata IPs must be rejected with `unsafe_callback_url` BEFORE the
// notification row is persisted or enqueued.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
});
// Deliberately NOT setting NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS (default false).

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';

const WRITE_KEY_RAW = 'nrk_notifications_ssrf_write_key';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildWebApp();
  await app.ready();

  const prisma = getPrisma() as unknown as {
    apiKey: { findMany: (args: unknown) => Promise<unknown[]> };
    user: { findUnique: (args: unknown) => Promise<unknown | null> };
    notification: { create: (args: unknown) => Promise<never> };
  };

  prisma.apiKey.findMany = async () => [
    {
      id: 'ssrf-write-key',
      keyHash: hashApiKey(WRITE_KEY_RAW),
      scopes: ['write'],
      name: 'ssrf test key',
    },
  ];

  prisma.user.findUnique = async () => ({
    id: 'user-1',
    phone: '6281234567890',
    nama: 'Tester',
    isActive: true,
  });

  // If the handler ever reaches persistence for an unsafe URL, fail loudly.
  prisma.notification.create = async () => {
    throw new Error('notification.create must not be called for unsafe callback URLs');
  };
});

afterAll(async () => {
  await app.close();
  await closeRedis();
});

async function postNotification(callbackUrl: string): Promise<{ statusCode: number; body: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/notifications',
    headers: { 'x-api-key': WRITE_KEY_RAW },
    payload: {
      phone: '6281234567890',
      message: 'tes',
      callbackUrl,
    },
  });
  return { statusCode: res.statusCode, body: res.body };
}

test('metadata endpoint callbackUrl is rejected at request time', async () => {
  const { statusCode, body } = await postNotification('http://169.254.169.254/latest/meta-data');
  assert.equal(statusCode, 400, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'unsafe_callback_url');
});

test('loopback callbackUrl is rejected at request time', async () => {
  const { statusCode, body } = await postNotification('http://127.0.0.1/hook');
  assert.equal(statusCode, 400, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'unsafe_callback_url');
});

test('RFC1918 callbackUrl is rejected at request time', async () => {
  const { statusCode, body } = await postNotification('http://10.0.0.5/hook');
  assert.equal(statusCode, 400, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'unsafe_callback_url');
});

test('IPv6 loopback callbackUrl is rejected at request time', async () => {
  const { statusCode, body } = await postNotification('http://[::1]/hook');
  assert.equal(statusCode, 400, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'unsafe_callback_url');
});

test('shape-invalid protocol still reports invalid_callback_url', async () => {
  const { statusCode, body } = await postNotification('ftp://example.com/hook');
  assert.equal(statusCode, 400, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'invalid_callback_url');
});

test('DNS yang gagal sementara → 503 callback_dns_unavailable, notifikasi tidak disimpan', async () => {
  onTestFinished(() => vi.mocked(lookup).mockReset());
  vi.mocked(lookup).mockImplementation(async () => {
    throw Object.assign(new Error('getaddrinfo EAI_AGAIN hooks.example.com'), { code: 'EAI_AGAIN' });
  });
  const { statusCode, body } = await postNotification('https://hooks.example.com/cb');
  assert.equal(statusCode, 503, body);
  assert.equal((JSON.parse(body) as { error: string }).error, 'callback_dns_unavailable');
});
