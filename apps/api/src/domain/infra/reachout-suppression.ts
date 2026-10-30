import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Redis-backed suppression list for WhatsApp 463 "account reach-out restriction".
 * When WA returns error 463 for a JID we block further outreach to that number
 * until the user sends an inbound message (proving they are reachable again).
 *
 * Key pattern mirrors outbound-throttle.ts.
 */
const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:reachout-block:`;

export type ReachOutBlock = {
  phone: string;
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

function blockKey(phone: string): string {
  return KEY_PREFIX + Buffer.from(phone, 'utf8').toString('base64url');
}

function phoneFromBlockKey(key: string): string | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  try {
    return Buffer.from(key.slice(KEY_PREFIX.length), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

export async function blockReachOut(phone: string, ttlMs: number): Promise<void> {
  await redis().set(blockKey(phone), '1', 'PX', ttlMs);
}

export async function isReachOutBlocked(phone: string): Promise<boolean> {
  const val = await redis().get(blockKey(phone));
  return val !== null;
}

export async function clearReachOut(phone: string): Promise<void> {
  await redis().del(blockKey(phone));
}

/** List all active reach-out blocks with remaining TTL (ms). */
export async function listReachOutBlocks(): Promise<ReachOutBlock[]> {
  const client = redis();
  const blocks: ReachOutBlock[] = [];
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
      const phone = phoneFromBlockKey(keys[i]!);
      if (!phone) continue;
      const ttlRaw = results?.[i]?.[1];
      const ttlMs = typeof ttlRaw === 'number' ? ttlRaw : -1;
      if (ttlMs === -2) continue; // key gone
      blocks.push({ phone, ttlMs: ttlMs < 0 ? 0 : ttlMs });
    }
  } while (cursor !== '0');

  blocks.sort((a, b) => a.phone.localeCompare(b.phone));
  return blocks;
}

/** Exported for unit tests. */
export const _test = {
  blockKey,
  phoneFromBlockKey,
  KEY_PREFIX,
  setRedisOverride(client: ReachOutRedis | null) {
    redisOverride = client;
  },
};
