import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Redis-backed suppression list for WhatsApp 463 "account reach-out restriction",
 * scoped per `(botId, phone)` pair.
 *
 * Outstanding legacy unscoped keys (from pre-multi-bot upgrades) apply ONLY to
 * the original bot (`bot_default`), preserving their remaining TTL.
 */
const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:reachout-block:`;
const SCOPED_PREFIX = `${KEY_PREFIX}bot:`;
const ORIGINAL_BOT_ID = 'bot_default';

export type ReachOutBlock = {
  phone: string;
  botId: string;
  ttlMs: number;
};

/** Minimal Redis surface used by this module (for unit tests). */
export type ReachOutRedis = {
  set(key: string, value: string, pxMode: 'PX', ttlMs: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  scan(
    cursor: string,
    matchMode: 'MATCH',
    pattern: string,
    countMode: 'COUNT',
    count: number,
  ): Promise<[string, string[]]>;
  pipeline(): {
    pttl(key: string): unknown;
    exec(): Promise<Array<[Error | null, unknown]> | null>;
  };
};

let redisOverride: ReachOutRedis | null = null;

function redis(): ReachOutRedis {
  return redisOverride ?? (getRedisConnection() as unknown as ReachOutRedis);
}

function blockKey(phone: string, botId?: string | null): string {
  const encodedPhone = Buffer.from(phone, 'utf8').toString('base64url');
  if (botId) {
    const encodedBot = Buffer.from(botId, 'utf8').toString('base64url');
    return `${SCOPED_PREFIX}${encodedBot}:${encodedPhone}`;
  }
  return KEY_PREFIX + encodedPhone;
}

function parseBlockKey(key: string): { botId: string; phone: string } | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  if (key.startsWith(SCOPED_PREFIX)) {
    const rest = key.slice(SCOPED_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0) return null;
    try {
      const botId = Buffer.from(rest.slice(0, sep), 'base64url').toString('utf8');
      const phone = Buffer.from(rest.slice(sep + 1), 'base64url').toString('utf8');
      return botId && phone ? { botId, phone } : null;
    } catch {
      return null;
    }
  }
  try {
    const phone = Buffer.from(key.slice(KEY_PREFIX.length), 'base64url').toString('utf8');
    return phone ? { botId: ORIGINAL_BOT_ID, phone } : null;
  } catch {
    return null;
  }
}

function phoneFromBlockKey(key: string): string | null {
  return parseBlockKey(key)?.phone ?? null;
}

export async function blockReachOut(
  phone: string,
  ttlMs: number,
  botId?: string | null,
): Promise<void> {
  await redis().set(blockKey(phone, botId), '1', 'PX', ttlMs);
}

export async function isReachOutBlocked(
  phone: string,
  botId?: string | null,
): Promise<boolean> {
  const client = redis();
  if (botId) {
    if ((await client.get(blockKey(phone, botId))) !== null) return true;
    // Unexpired legacy restriction applies to the original bot only.
    if (botId === ORIGINAL_BOT_ID) {
      return (await client.get(blockKey(phone))) !== null;
    }
    return false;
  }
  if ((await client.get(blockKey(phone))) !== null) return true;
  return (await client.get(blockKey(phone, ORIGINAL_BOT_ID))) !== null;
}

export async function clearReachOut(phone: string, botId?: string | null): Promise<void> {
  const client = redis();
  if (botId) {
    await client.del(blockKey(phone, botId));
    if (botId === ORIGINAL_BOT_ID) {
      await client.del(blockKey(phone));
    }
    return;
  }
  await client.del(blockKey(phone));
  await client.del(blockKey(phone, ORIGINAL_BOT_ID));
}

/** List all active reach-out blocks with bot attribution and remaining TTL (ms). */
export async function listReachOutBlocks(filterBotId?: string): Promise<ReachOutBlock[]> {
  const client = redis();
  const dedup = new Map<string, ReachOutBlock>();
  let cursor = '0';
  do {
    const [next, keys] = await client.scan(cursor, 'MATCH', `${KEY_PREFIX}*`, 'COUNT', 100);
    cursor = next;
    if (keys.length === 0) continue;
    const pipeline = client.pipeline();
    for (const key of keys) {
      pipeline.pttl(key);
    }
    const results = await pipeline.exec();
    for (let i = 0; i < keys.length; i++) {
      const parsed = parseBlockKey(keys[i]!);
      if (!parsed) continue;
      if (filterBotId && parsed.botId !== filterBotId) continue;
      const ttlRaw = results?.[i]?.[1];
      const ttlMs = typeof ttlRaw === 'number' ? ttlRaw : -1;
      if (ttlMs === -2) continue; // key gone
      const clampedTtl = ttlMs < 0 ? 0 : ttlMs;
      const mapKey = `${parsed.botId}:${parsed.phone}`;
      const existing = dedup.get(mapKey);
      if (!existing || clampedTtl > existing.ttlMs) {
        dedup.set(mapKey, { phone: parsed.phone, botId: parsed.botId, ttlMs: clampedTtl });
      }
    }
  } while (cursor !== '0');

  const blocks = [...dedup.values()];
  blocks.sort((a, b) => a.phone.localeCompare(b.phone) || a.botId.localeCompare(b.botId));
  return blocks;
}

/** Exported for unit tests. */
export const _test = {
  blockKey,
  phoneFromBlockKey,
  parseBlockKey,
  KEY_PREFIX,
  setRedisOverride(client: ReachOutRedis | null) {
    redisOverride = client;
  },
};
