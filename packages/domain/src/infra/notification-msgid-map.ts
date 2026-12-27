import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * One-shot map: (botId, WhatsApp message-id) → notificationId.
 * Allows the async 463 ack handler to reconcile a failed delivery back to its
 * notification row and fire at most one failure webhook, even when two bots
 * share the same WhatsApp message ID.
 *
 * Outstanding legacy unscoped keys remain readable/consumable ONLY for the
 * original bot (`bot_default`), retaining their remaining Redis TTL.
 */
const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:notif:msgid:`;
const MIN_TTL_MS = 60_000;
const ORIGINAL_BOT_ID = 'bot_default';

const TAKE_LUA = `
local val = redis.call('get', KEYS[1])
if val then
  redis.call('del', KEYS[1])
end
return val
`;

function legacyMsgIdKey(waMsgId: string): string {
  return KEY_PREFIX + Buffer.from(waMsgId, 'utf8').toString('base64url');
}

function scopedMsgIdKey(botId: string, waMsgId: string): string {
  const b = Buffer.from(botId, 'utf8').toString('base64url');
  const m = Buffer.from(waMsgId, 'utf8').toString('base64url');
  return `${KEY_PREFIX}bot:${b}:${m}`;
}

export async function setNotificationMsgId(
  waMsgId: string,
  notificationId: string,
  ttlMs: number,
  botId?: string | null,
): Promise<void> {
  const redis = getRedisConnection();
  const safeTtl = Math.max(MIN_TTL_MS, ttlMs);
  const key = botId ? scopedMsgIdKey(botId, waMsgId) : legacyMsgIdKey(waMsgId);
  await redis.set(key, notificationId, 'PX', safeTtl);
}

async function atomicTake(key: string): Promise<string | null> {
  const redis = getRedisConnection();
  const value = await redis.eval(TAKE_LUA, 1, key);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Atomically consumes a matching mapping once so duplicate 463 receipts fire at most one callback.
 * When `botId` is the original bot (`bot_default`), falls back to an outstanding legacy unscoped
 * mapping while keeping secondary bots strictly isolated from legacy keys.
 */
export async function takeNotificationMsgId(
  waMsgId: string,
  botId?: string | null,
): Promise<string | null> {
  if (botId) {
    const scoped = await atomicTake(scopedMsgIdKey(botId, waMsgId));
    if (scoped) return scoped;
    if (botId === ORIGINAL_BOT_ID) {
      return atomicTake(legacyMsgIdKey(waMsgId));
    }
    return null;
  }
  const legacy = await atomicTake(legacyMsgIdKey(waMsgId));
  if (legacy) return legacy;
  return atomicTake(scopedMsgIdKey(ORIGINAL_BOT_ID, waMsgId));
}

export const _test = {
  legacyMsgIdKey,
  scopedMsgIdKey,
};
