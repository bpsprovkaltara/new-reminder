import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';
import { logWhatsapp as logger } from '../logger';

export const INBOUND_MESSAGE_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_PREFIX = `${REDIS_KEY_PREFIX}whatsapp:inbound:msgid:`;

type InboundDedupRedis = {
  set(key: string, value: string, mode: 'PX', ttlMs: number, nx: 'NX'): Promise<'OK' | null>;
};

let redisOverride: InboundDedupRedis | null = null;

function messageKey(messageId: string): string {
  return `${KEY_PREFIX}${Buffer.from(messageId, 'utf8').toString('base64url')}`;
}

/** Run an inbound handler once per non-empty WhatsApp message ID. */
export async function processInboundMessageOnce<T>(messageId: string, process: () => Promise<T>): Promise<T | undefined> {
  if (!messageId) return process();

  try {
    const redis = redisOverride ?? (getRedisConnection() as unknown as InboundDedupRedis);
    const result = await redis.set(messageKey(messageId), '1', 'PX', INBOUND_MESSAGE_DEDUP_TTL_MS, 'NX');
    if (result !== 'OK') {
      logger.info('[WhatsApp] Duplicate inbound message skipped');
      return undefined;
    }
  } catch {
    // Do not drop legitimate inbound replies when Redis is unavailable.
    logger.warn('[WhatsApp] Inbound message deduplication unavailable; processing message');
  }

  return process();
}

export const _test = {
  setRedisOverride(redis: InboundDedupRedis | null): void {
    redisOverride = redis;
  },
};
