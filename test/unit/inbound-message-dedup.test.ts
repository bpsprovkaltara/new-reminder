import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { REDIS_KEY_PREFIX } from '../../apps/api/src/domain/infra/redis';
import {
  _test,
  INBOUND_MESSAGE_DEDUP_TTL_MS,
  processInboundMessageOnce,
} from '../../apps/api/src/domain/infra/inbound-message-dedup';

type Entry = { value: string; expiresAt: number };
const store = new Map<string, Entry>();
const setCalls: Array<{ key: string; mode: 'PX'; ttlMs: number; nx: 'NX' }> = [];

const fakeRedis = {
  async set(key: string, value: string, mode: 'PX', ttlMs: number, nx: 'NX') {
    setCalls.push({ key, mode, ttlMs, nx });
    const existing = store.get(key);
    if (nx === 'NX' && existing && existing.expiresAt > Date.now()) return null;
    store.set(key, { value, expiresAt: Date.now() + ttlMs });
    return 'OK' as const;
  },
};

afterEach(() => {
  store.clear();
  setCalls.length = 0;
  _test.setRedisOverride(null);
});

test('deduplicates an inbound ID with prefixed Redis SET NX and TTL before processing', async () => {
  _test.setRedisOverride(fakeRedis);
  let handled = 0;

  await processInboundMessageOnce('wa-message-id', async () => { handled += 1; });
  await processInboundMessageOnce('wa-message-id', async () => { handled += 1; });

  assert.equal(handled, 1);
  assert.deepEqual(setCalls[0], {
    key: `${REDIS_KEY_PREFIX}whatsapp:inbound:msgid:${Buffer.from('wa-message-id').toString('base64url')}`,
    mode: 'PX',
    ttlMs: INBOUND_MESSAGE_DEDUP_TTL_MS,
    nx: 'NX',
  });
  assert.equal(setCalls.length, 2);
});

test('does not deduplicate messages with an empty ID', async () => {
  _test.setRedisOverride(fakeRedis);
  let handled = 0;

  await processInboundMessageOnce('', async () => { handled += 1; });
  await processInboundMessageOnce('', async () => { handled += 1; });

  assert.equal(handled, 2);
  assert.equal(setCalls.length, 0);
});
