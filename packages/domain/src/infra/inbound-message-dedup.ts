import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';
import { logWhatsapp as logger } from '../logger';

export const INBOUND_MESSAGE_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_PREFIX = `${REDIS_KEY_PREFIX}whatsapp:inbound:msgid:`;

type InboundDedupRedis = {
  set(key: string, value: string, mode: 'PX', ttlMs: number, nx: 'NX'): Promise<'OK' | null>;
};

let redisOverride: InboundDedupRedis | null = null;

function messageKey(messageId: string, botId?: string | null): string {
  const encodedMsg = Buffer.from(messageId, 'utf8').toString('base64url');
  if (botId) {
    const encodedBot = Buffer.from(botId, 'utf8').toString('base64url');
    return `${KEY_PREFIX}bot:${encodedBot}:${encodedMsg}`;
  }
  return `${KEY_PREFIX}${encodedMsg}`;
}

/**
 * Run an inbound handler once per non-empty WhatsApp message ID, scoped to the receiving bot
 * so identical message IDs on two bots never hide each other's inbound events.
 */
export async function processInboundMessageOnce<T>(
  messageId: string,
  process: () => Promise<T>,
  botId?: string | null,
): Promise<T | undefined> {
  if (!messageId) return process();

  try {
    const redis = redisOverride ?? (getRedisConnection() as unknown as InboundDedupRedis);
    const result = await redis.set(
      messageKey(messageId, botId),
      '1',
      'PX',
      INBOUND_MESSAGE_DEDUP_TTL_MS,
      'NX',
    );
    if (result !== 'OK') {
      logger.info({ botId: botId ?? null }, '[WhatsApp] Duplicate inbound message skipped');
      return undefined;
    }
  } catch {
    // Do not drop legitimate inbound replies when Redis is unavailable.
    logger.warn({ botId: botId ?? null }, '[WhatsApp] Inbound message deduplication unavailable; processing message');
  }

  return process();
}

export const _test = {
  messageKey,
  setRedisOverride(redis: InboundDedupRedis | null): void {
    redisOverride = redis;
  },
};
