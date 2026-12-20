import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/** Default cooldown between polite "register in Menara" replies to the same unknown number. */
export const UNKNOWN_SENDER_COOLDOWN_MS = 10 * 60 * 1000;

export type UnknownSenderCooldownRedis = {
  set(
    key: string,
    value: string,
    pxMode: 'PX',
    ttlMs: number,
    nxMode: 'NX',
  ): Promise<'OK' | null>;
};

let redisOverride: UnknownSenderCooldownRedis | null = null;

function redis(): UnknownSenderCooldownRedis {
  return redisOverride ?? (getRedisConnection() as unknown as UnknownSenderCooldownRedis);
}

export function unknownSenderCooldownKey(phone: string): string {
  return `${REDIS_KEY_PREFIX}unknown-sender-reply:${phone}`;
}

/**
 * Returns true if a polite Menara-authority rejection reply should be sent to `phone`
 * (no reply was sent within the cooldown window). Fails closed on Redis error so we
 * never spam unknown numbers.
 */
export async function tryAcquireUnknownSenderReplyCooldown(
  phone: string,
  cooldownMs: number = UNKNOWN_SENDER_COOLDOWN_MS,
): Promise<boolean> {
  if (cooldownMs <= 0) return true;
  try {
    const result = await redis().set(unknownSenderCooldownKey(phone), '1', 'PX', cooldownMs, 'NX');
    return result === 'OK';
  } catch {
    return false;
  }
}

export const _test = {
  unknownSenderCooldownKey,
  setRedisOverride(client: UnknownSenderCooldownRedis | null) {
    redisOverride = client;
  },
};
