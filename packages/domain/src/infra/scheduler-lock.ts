import { randomUUID } from 'node:crypto';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Audit B2: Redis leader lock so only one scheduler replica dispatches
 * reminders. A follower replica's tick becomes a no-op (it only advances its
 * minute bookkeeping) instead of double-dispatching deliveries and health
 * reports.
 *
 * Key pattern mirrors reachout-suppression.ts / outbound-throttle.ts.
 */

const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:scheduler:leader:`;
const LOCK_TTL_MS = 90_000;

// Per-process identity: a restart of the same process gets a fresh owner id,
// so stale locks from the dead process never block it beyond one TTL.
const defaultOwner = randomUUID();

/** Minimal Redis surface used by this module (for unit tests). */
export type SchedulerLockRedis = {
  set(key: string, value: string, mode: 'PX', ttlMs: number, nx: 'NX'): Promise<'OK' | null>;
  eval(
    script: string,
    numKeys: number,
    key: string,
    arg1: string,
    arg2?: string,
  ): Promise<number>;
};

let redisOverride: SchedulerLockRedis | null = null;

function redis(): SchedulerLockRedis {
  return redisOverride ?? (getRedisConnection() as unknown as SchedulerLockRedis);
}

function blockKey(): string {
  // Single well-known key; base64url suffix keeps the pattern consistent with
  // sibling infra modules and safe for clustered Redis key analysis.
  return `${KEY_PREFIX}default`;
}

/** Renew script: extend TTL only when the caller still owns the lock. */
const RENEW_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end`;

/** Release script: delete only when the caller still owns the lock. */
const RELEASE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

export async function acquireOrRenewSchedulerLock(
  owner: string = defaultOwner,
): Promise<boolean> {
  const key = blockKey();
  const acquired = await redis().set(key, owner, 'PX', LOCK_TTL_MS, 'NX');
  if (acquired === 'OK') return true;
  const renewed = await redis().eval(RENEW_LUA, 1, key, owner, String(LOCK_TTL_MS));
  return renewed === 1;
}

export async function releaseSchedulerLock(owner: string = defaultOwner): Promise<void> {
  await redis().eval(RELEASE_LUA, 1, blockKey(), owner);
}

export const _test = {
  KEY_PREFIX,
  LOCK_TTL_MS,
  setRedisOverride(client: SchedulerLockRedis | null) {
    redisOverride = client;
  },
};
