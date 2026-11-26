import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

const store = new Map<string, string>();

vi.mock('../../src/repositories/wa-auth.repository', () => ({
  waAuthGet: async (sessionId: string, key: string) => store.get(`${sessionId}::${key}`) ?? null,
  waAuthSet: async (sessionId: string, key: string, data: string) => {
    store.set(`${sessionId}::${key}`, data);
  },
  waAuthDel: async (sessionId: string, key: string) => {
    store.delete(`${sessionId}::${key}`);
  },
}));

import { useDBAuthState } from '../../src/adapters/messaging/db-auth-state';

const SESSION = 'unit-auth-state';

test('useDBAuthState initializes creds, round-trips keys, and deletes null values', async () => {
  store.clear();
  const first = await useDBAuthState(SESSION);
  assert.equal(typeof first.state.creds.noiseKey, 'object');
  await first.saveCreds();
  assert.ok(store.has(`${SESSION}::creds`));

  await first.state.keys.set({
    'pre-key': { a: { pub: 1 }, b: null, c: undefined },
    'app-state-sync-key': { k1: {} },
  });
  assert.ok(store.has(`${SESSION}::pre-key-a`));
  assert.equal(store.has(`${SESSION}::pre-key-b`), false);
  assert.equal(store.has(`${SESSION}::pre-key-c`), false);

  const got = await first.state.keys.get('pre-key', ['a', 'missing']);
  assert.deepEqual(got.a, { pub: 1 });
  assert.equal(got.missing, undefined);

  const sync = await first.state.keys.get('app-state-sync-key', ['k1']);
  assert.ok(sync.k1);

  const empty = await first.state.keys.get('pre-key', []);
  assert.deepEqual(empty, {});

  const second = await useDBAuthState(SESSION);
  assert.ok(second.state.creds.noiseKey);
});
