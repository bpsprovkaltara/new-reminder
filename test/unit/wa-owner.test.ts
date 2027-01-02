import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';

vi.mock('../../src/infra/redis', () => ({ REDIS_KEY_PREFIX: 't:', getRedisConnection: () => { throw new Error('use override'); } }));

import {
  _test,
  acquireSessionOwner,
  getSessionOwner,
  ownerKey,
  releaseSessionOwner,
  startOwnerHeartbeat,
  waitForSessionOwner,
} from '../../src/infra/wa-owner';

// In-memory Redis: SET NX, GET, and the module's two compare-then-act Lua scripts.
const store = new Map<string, string>();
const fake = {
  set: async (key: string, value: string) => {
    if (store.has(key)) return null;
    store.set(key, value);
    return 'OK' as const;
  },
  get: async (key: string) => store.get(key) ?? null,
  eval: async (script: string, _n: number, key: string, owner: string) => {
    if (store.get(key) !== owner) return 0;
    if (script.includes("'del'")) store.delete(key);
    return 1;
  },
};
const KEY = 't:whatsapp:owner:default';
const OTHER = 'other-host:1';

beforeEach(() => {
  store.clear();
  _test.reset();
  _test.setRedisOverride(fake);
});
afterEach(() => {
  vi.useRealTimers();
  _test.reset();
  _test.setRedisOverride(null);
});

test('acquire takes a free lock as host:pid under the prefixed key, and renews its own', async () => {
  assert.equal(ownerKey('default'), KEY);
  assert.equal(await acquireSessionOwner('default'), true);
  assert.match((await getSessionOwner('default')) ?? '', /:\d+$/);
  assert.equal(await acquireSessionOwner('default'), true); // renew, still ours
});

test('acquire refuses a lock held by another process', async () => {
  store.set(KEY, OTHER);
  assert.equal(await acquireSessionOwner('default'), false);
  assert.equal(store.get(KEY), OTHER);
});

test('wait blocks while another process owns the session and resolves once it releases', async () => {
  vi.useFakeTimers();
  store.set(KEY, OTHER);
  const onWait = vi.fn();
  let done = false;
  const waiting = waitForSessionOwner('default', onWait).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(6_000);
  assert.equal(done, false);
  assert.equal(onWait.mock.calls[0]?.[0], OTHER);
  store.delete(KEY); // old container shut down
  await vi.advanceTimersByTimeAsync(2_000);
  await waiting;
  assert.equal(store.get(KEY), _test.ownerId);
});

test('heartbeat reports a lost lock once when another process holds it', async () => {
  vi.useFakeTimers();
  assert.equal(await acquireSessionOwner('default'), true);
  const onLost = vi.fn();
  startOwnerHeartbeat('default', onLost);
  await vi.advanceTimersByTimeAsync(_test.REFRESH_MS);
  assert.equal(onLost.mock.calls.length, 0);
  store.set(KEY, OTHER); // ours expired during an outage and someone else took it
  await vi.advanceTimersByTimeAsync(_test.REFRESH_MS * 3);
  assert.equal(onLost.mock.calls.length, 1);
});

test('release deletes only our own lock and aborts a pending wait', async () => {
  store.set(KEY, OTHER);
  await releaseSessionOwner('default');
  assert.equal(store.get(KEY), OTHER, 'must not delete another owner');
  await assert.rejects(waitForSessionOwner('default'), /aborted by shutdown/);

  _test.reset();
  store.delete(KEY);
  assert.equal(await acquireSessionOwner('default'), true);
  await releaseSessionOwner('default');
  assert.equal(store.has(KEY), false);
});

test('a disabled bot releases its lock and can take it again', async () => {
  assert.equal(await acquireSessionOwner('default'), true);
  await releaseSessionOwner('default', { abortWait: false });
  assert.equal(store.has(KEY), false);
  await waitForSessionOwner('default');
  assert.equal(store.has(KEY), true);
});
