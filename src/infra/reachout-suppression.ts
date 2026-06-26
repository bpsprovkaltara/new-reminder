import { getRedisConnection } from './redis';

/**
 * Redis-backed suppression list for WhatsApp 463 "account reach-out restriction".
 * When WA returns error 463 for a JID we block further outreach to that number
 * until the user sends an inbound message (proving they are reachable again).
 *
 * Key pattern mirrors outbound-throttle.ts.
 */
const KEY_PREFIX = 'reminder:reachout-block:';

function blockKey(phone: string): string {
  return KEY_PREFIX + Buffer.from(phone, 'utf8').toString('base64url');
}

export async function blockReachOut(phone: string, ttlMs: number): Promise<void> {
  const redis = getRedisConnection();
  await redis.set(blockKey(phone), '1', 'PX', ttlMs);
}

export async function isReachOutBlocked(phone: string): Promise<boolean> {
  const redis = getRedisConnection();
  const val = await redis.get(blockKey(phone));
  return val !== null;
}

export async function clearReachOut(phone: string): Promise<void> {
  const redis = getRedisConnection();
  await redis.del(blockKey(phone));
}
