import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'vitest';
import {
  tryAcquireFailureAlertCooldown,
  tryAcquireOperatorAlertCooldown,
  _test,
  type FailureAlertRedis,
} from '../../src/infra/failure-alert-cooldown';

function createMemoryRedis(): FailureAlertRedis {
  const store = new Map<string, { value: string; expiresAt: number }>();

  function alive(key: string): boolean {
    const row = store.get(key);
    if (!row) return false;
    if (row.expiresAt <= Date.now()) {
      store.delete(key);
      return false;
    }
    return true;
  }

  return {
    async set(key, value, _px, ttlMs, _nx) {
      if (alive(key)) return null;
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return 'OK';
    },
  };
}

describe('failure-alert-cooldown', () => {
  afterEach(() => {
    _test.setRedisOverride(null);
  });

  it('acquires the cooldown on first call', async () => {
    _test.setRedisOverride(createMemoryRedis());
    const acquired = await tryAcquireFailureAlertCooldown(60_000);
    assert.equal(acquired, true);
  });

  it('does not acquire again while the cooldown is active', async () => {
    _test.setRedisOverride(createMemoryRedis());
    assert.equal(await tryAcquireFailureAlertCooldown(60_000), true);
    assert.equal(await tryAcquireFailureAlertCooldown(60_000), false);
  });

  it('acquires again once the cooldown expires', async () => {
    _test.setRedisOverride(createMemoryRedis());
    assert.equal(await tryAcquireFailureAlertCooldown(1), true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await tryAcquireFailureAlertCooldown(1), true);
  });

  it('allows immediately without hitting Redis when cooldownMs is 0', async () => {
    let calls = 0;
    _test.setRedisOverride({
      async set() {
        calls += 1;
        return 'OK';
      },
    });
    assert.equal(await tryAcquireFailureAlertCooldown(0), true);
    assert.equal(await tryAcquireOperatorAlertCooldown('logged_out', 0), true);
    assert.equal(calls, 0);
  });
});
