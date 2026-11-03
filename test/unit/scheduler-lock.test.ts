import { test, beforeEach, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

// Audit B2: only one scheduler replica may dispatch reminders. The Redis
// leader lock (SET NX PX + owner-checked renew/release) makes a second
// replica idle instead of double-dispatching health reports / deliveries.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

type FakeEntry = { value: string; expiresAt: number };

function makeFakeRedis(store: Map<string, FakeEntry>) {
  const now = () => Date.now();
  return {
    // Mirrors real Redis: without NX, SET overwrites an existing key.
    async set(key: string, value: string, mode: 'PX', ttlMs: number, nx?: 'NX') {
      const existing = store.get(key);
      if (nx === 'NX' && existing && existing.expiresAt > now()) return null;
      store.set(key, { value, expiresAt: now() + ttlMs });
      return 'OK';
    },
    async get(key: string) {
      const e = store.get(key);
      if (!e || e.expiresAt <= now()) return null;
      return e.value;
    },
    /** Minimal Lua compare-and-pexpire used by the real module. */
    async eval(script: string, numKeys: number, key: string, arg1: string, arg2?: string) {
      void script;
      const target = store.get(key);
      if (numKeys !== 1 || !target || target.value !== arg1) return 0;
      if (arg2 === undefined) {
        store.delete(key);
        return 1;
      }
      target.expiresAt = now() + Number(arg2);
      return 1;
    },
  };
}

let mod: typeof import('../../src/infra/scheduler-lock');
const store = new Map<string, FakeEntry>();

beforeEach(async () => {
  store.clear();
  mod = await import('../../src/infra/scheduler-lock');
  mod._test.setRedisOverride(makeFakeRedis(store) as never);
});

afterEach(() => {
  mod._test.setRedisOverride(null);
});

test('replika pertama memimpin, replika kedua idle', async () => {
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-a'), true);
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-b'), false);
});

test('leader yang sama me-renew lock', async () => {
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-a'), true);
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-a'), true);
});

test('release menghapus lock sehingga replika lain bisa memimpin', async () => {
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-a'), true);
  await mod.releaseSchedulerLock('leader-a');
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-b'), true);
});

test('follower tidak boleh me-release lock leader', async () => {
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-a'), true);
  await mod.releaseSchedulerLock('leader-b');
  assert.equal(await mod.acquireOrRenewSchedulerLock('leader-b'), false, 'lock leader harus tetap ada');
});
