import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../../src/infra/redis', () => ({
  REDIS_KEY_PREFIX: 't:',
  getRedisConnection: () => ({
    set: async (key: string, value: string) => { store.set(key, value); return 'OK'; },
    get: async (key: string) => store.get(key) ?? null,
  }),
}));

import { getSessionOwner, ownerKey, startOwnerHeartbeat, stopOwnerHeartbeat } from '../../src/infra/wa-owner';

afterEach(() => {
  stopOwnerHeartbeat('default');
  store.clear();
});

test('heartbeat marks the session owner under a prefixed key', async () => {
  assert.equal(await getSessionOwner('default'), null);
  startOwnerHeartbeat('default');
  startOwnerHeartbeat('default'); // idempotent
  await vi.waitFor(async () => assert.match((await getSessionOwner('default')) ?? '', /:\d+$/));
  assert.equal(ownerKey('default'), 't:whatsapp:owner:default');
});
