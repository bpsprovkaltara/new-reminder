import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

import { runShutdown } from '../../src/infra/shutdown';

describe('runShutdown', () => {
  it('menjalankan langkah sesuai urutan', async () => {
    const ran: string[] = [];
    const finished = await runShutdown(
      ['http', 'queue', 'redis'].map((label) => ({ label, run: async () => { ran.push(label); } })),
      1000,
    );
    assert.equal(finished, true);
    assert.deepEqual(ran, ['http', 'queue', 'redis']);
  });

  it('langkah yang gagal tidak menghentikan langkah berikutnya', async () => {
    const ran: string[] = [];
    const finished = await runShutdown(
      [
        { label: 'boom', run: () => { throw new Error('boom'); } },
        { label: 'db', run: async () => { ran.push('db'); } },
      ],
      1000,
    );
    assert.equal(finished, true);
    assert.deepEqual(ran, ['db']);
  });

  it('berhenti di deadline bila sebuah langkah menggantung', async () => {
    const startedAt = Date.now();
    // The helper's timer is unref'd (a live process has other handles); keep this test's loop alive.
    const keepAlive = setTimeout(() => {}, 1000);
    const finished = await runShutdown([{ label: 'hang', run: () => new Promise<void>(() => {}) }], 50);
    clearTimeout(keepAlive);
    assert.equal(finished, false);
    assert.ok(Date.now() - startedAt < 500);
  });
});
