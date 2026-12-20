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
  if (cooldownMs <= 0) return true;
  const result = await redis().set(COOLDOWN_KEY, '1', 'PX', cooldownMs, 'NX');
  return result === 'OK';
}

/** Per-kind cooldown for the operator webhook. Kind is a closed token, never a phone. */
export function operatorAlertCooldownKey(kind: string): string {
  return `${REDIS_KEY_PREFIX}operator-alert:${kind}`;
}

export async function tryAcquireOperatorAlertCooldown(
  kind: string,
  cooldownMs: number,
): Promise<boolean> {
  if (!/^[a-z_]{1,40}$/.test(kind)) return false;
  if (cooldownMs <= 0) return true;
  const result = await redis().set(operatorAlertCooldownKey(kind), '1', 'PX', cooldownMs, 'NX');
  return result === 'OK';
}

/** Exported for unit tests. */
export const _test = {
  COOLDOWN_KEY,
  operatorAlertCooldownKey,
  setRedisOverride(client: FailureAlertRedis | null) {
    redisOverride = client;
  },
};
