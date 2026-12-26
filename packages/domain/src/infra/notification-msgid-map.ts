import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * One-shot map: WhatsApp message-id → notificationId.
 * Allows the async 463 ack handler to reconcile a failed delivery back to its
 * notification row and fire the failure webhook.
 *
 * Key pattern matches outbound-throttle.ts style.
 */
const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:notif:msgid:`;
const MIN_TTL_MS = 60_000;

function msgIdKey(waMsgId: string): string {
  return KEY_PREFIX + Buffer.from(waMsgId, 'utf8').toString('base64url');
}

export async function setNotificationMsgId(
  waMsgId: string,
  notificationId: string,
  ttlMs: number,
): Promise<void> {
  const redis = getRedisConnection();
  const safeTtl = Math.max(MIN_TTL_MS, ttlMs);
  await redis.set(msgIdKey(waMsgId), notificationId, 'PX', safeTtl);
}

/**
 * GET then DEL — consumes the mapping so each 463 fires at most one webhook.
 * Returns the notificationId or null if not found.
 */
export async function takeNotificationMsgId(waMsgId: string): Promise<string | null> {
  const redis = getRedisConnection();
  const key = msgIdKey(waMsgId);
  const value = await redis.get(key);
  if (!value) return null;
  await redis.del(key);
  return value;
}
