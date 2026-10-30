import Redis from 'ioredis';
import { env } from '../config/env';

/** Prepended to every key and BullMQ prefix so parallel test runs never share a keyspace. */
export const REDIS_KEY_PREFIX = env.REDIS_KEY_PREFIX;
/** BullMQ `prefix` option; `bull` is BullMQ's default. */
export const BULLMQ_PREFIX = `${REDIS_KEY_PREFIX}bull`;

let shared: Redis | null = null;
const duplicates = new Set<Redis>();

export function getRedisConnection(): Redis {
  if (!shared) {
    if (!env.REDIS_URL?.trim()) {
      throw new Error('REDIS_URL is required');
    }
    shared = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  }
  return shared;
}

export function duplicateRedis(): Redis {
  const conn = getRedisConnection().duplicate();
  duplicates.add(conn);
  // 'end', not 'close': 'close' also fires on a transient drop that ioredis reconnects from.
  conn.once('end', () => {
    duplicates.delete(conn);
  });
  return conn;
}

export async function closeRedis(): Promise<void> {
  // Duplicated connections (BullMQ queues/workers, throttle, etc.) are owned by
  // us even though BullMQ received them as pre-built instances — quit each one
  // so shutdown and test runners do not hang on open sockets.
  for (const conn of [...duplicates]) {
    try {
      await conn.quit();
      // quit() resolves on the server reply; the socket (status 'end') closes a beat later.
      if (conn.status !== 'end') await new Promise<void>((resolve) => { conn.once('end', () => resolve()); setTimeout(resolve, 2_000).unref(); });
    } catch {
      conn.disconnect();
    }
  }
  duplicates.clear();
  if (shared) {
    await shared.quit();
    shared = null;
  }
}
