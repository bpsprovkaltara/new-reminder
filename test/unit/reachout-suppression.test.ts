import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  blockReachOut,
  clearReachOut,
  isReachOutBlocked,
  listReachOutBlocks,
  _test,
  type ReachOutRedis,
} from '../../src/infra/reachout-suppression';

function createMemoryRedis(): ReachOutRedis {
  const store = new Map<string, { value: string; expiresAt: number | null }>();

  function alive(key: string): boolean {
    const row = store.get(key);
    if (!row) return false;
    if (row.expiresAt != null && row.expiresAt <= Date.now()) {
      store.delete(key);
      return false;
    }
    return true;
  }

  return {
    async set(key, value, _px, ttlMs) {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    async get(key) {
      return alive(key) ? (store.get(key)?.value ?? null) : null;
    },
    async del(key) {
      const existed = store.delete(key);
      return existed ? 1 : 0;
    },
    async scan(_cursor, _matchMode, pattern) {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix) && alive(k));
      return ['0', keys];
    },
    pipeline() {
      const keys: string[] = [];
      return {
        pttl(key: string) {
          keys.push(key);
        },
        async exec() {
          return keys.map((key) => {
            if (!alive(key)) return [null, -2] as [Error | null, unknown];
            const row = store.get(key)!;
            const ttl = row.expiresAt == null ? -1 : Math.max(0, row.expiresAt - Date.now());
            return [null, ttl] as [Error | null, unknown];
          });
        },
      };
    },
  };
}

afterEach(() => {
  _test.setRedisOverride(null);
});

describe('reachout-suppression key helpers', () => {
  it('round-trips phone through blockKey / phoneFromBlockKey', () => {
    const phone = '6281234567890';
    const key = _test.blockKey(phone);
    assert.ok(key.startsWith(_test.KEY_PREFIX));
    assert.equal(_test.phoneFromBlockKey(key), phone);
  });

  it('returns null for non-prefixed keys', () => {
    assert.equal(_test.phoneFromBlockKey('other:foo'), null);
  });

  it('handles unicode-safe base64url phones', () => {
    const phone = '62811_abc';
    assert.equal(_test.phoneFromBlockKey(_test.blockKey(phone)), phone);
  });
});

describe('reachout-suppression list/clear', () => {
  it('blocks, lists with TTL, and clears a phone', async () => {
    _test.setRedisOverride(createMemoryRedis());

    assert.equal(await isReachOutBlocked('628111'), false);
    await blockReachOut('628111', 60_000);
    await blockReachOut('628222', 120_000);
    assert.equal(await isReachOutBlocked('628111'), true);

    const listed = await listReachOutBlocks();
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map((b) => b.phone),
      ['628111', '628222'],
    );
    assert.ok(listed[0]!.ttlMs > 0);
    assert.ok(listed[0]!.ttlMs <= 60_000);
    assert.ok(listed[1]!.ttlMs > 50_000);

    await clearReachOut('628111');
    assert.equal(await isReachOutBlocked('628111'), false);
    const after = await listReachOutBlocks();
    assert.equal(after.length, 1);
    assert.equal(after[0]!.phone, '628222');
  });

  it('returns empty list when nothing is blocked', async () => {
    _test.setRedisOverride(createMemoryRedis());
    assert.deepEqual(await listReachOutBlocks(), []);
  });
});
