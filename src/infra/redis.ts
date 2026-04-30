import Redis from 'ioredis';
import { env } from '../config/env';

let shared: Redis | null = null;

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
  return getRedisConnection().duplicate();
}

export async function closeRedis(): Promise<void> {
  if (shared) {
    await shared.quit();
    shared = null;
  }
}
