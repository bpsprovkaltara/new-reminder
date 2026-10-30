import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Redis-backed cooldown gate for WhatsApp delivery-failure alerts to admins.
 * A single shared key (not per-phone/per-job) so repeated failures across the
 * fleet during an incident don't spam admins faster than the cooldown window.
 */
const COOLDOWN_KEY = `${REDIS_KEY_PREFIX}reminder:failure-alert:cooldown`;

/** Minimal Redis surface used by this module (for unit tests). */
export type FailureAlertRedis = {
  set(
    key: string,
    value: string,
    pxMode: 'PX',
    ttlMs: number,
    nxMode: 'NX',
  ): Promise<'OK' | null>;
};

let redisOverride: FailureAlertRedis | null = null;

function redis(): FailureAlertRedis {
  return redisOverride ?? (getRedisConnection() as unknown as FailureAlertRedis);
}

/**
 * Attempts to acquire the cooldown; returns true (alert should be sent) only
 * if no alert has fired within the last `cooldownMs`.
 */
export async function tryAcquireFailureAlertCooldown(cooldownMs: number): Promise<boolean> {
  const result = await redis().set(COOLDOWN_KEY, '1', 'PX', cooldownMs, 'NX');
  return result === 'OK';
}

/** Exported for unit tests. */
export const _test = {
  COOLDOWN_KEY,
  setRedisOverride(client: FailureAlertRedis | null) {
    redisOverride = client;
  },
};
