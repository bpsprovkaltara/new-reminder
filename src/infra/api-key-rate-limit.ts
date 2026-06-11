import { getRedisConnection } from './redis';

const KEY_PREFIX = 'notify:ratelimit:apikey:';

/** Atomic sliding-window rate limit (sorted set per API key). */
const RATE_SCRIPT = `
local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local max_count = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local jitter = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now_ms - window_ms)
local count = tonumber(redis.call('ZCARD', key))
if count >= max_count then
  return 0
end
redis.call('ZADD', key, now_ms, now_ms .. '-' .. jitter)
redis.call('PEXPIRE', key, window_ms + 1000)
return 1
`;

/**
 * Returns true if the request is allowed (under limit).
 * Uses an atomic Lua sliding window to prevent race conditions.
 */
export async function checkApiKeyRateLimit(
  keyId: string,
  maxPerWindow: number,
  windowMs: number,
): Promise<boolean> {
  const redis = getRedisConnection();
  const key = KEY_PREFIX + keyId;
  const jitter = String(Math.floor(Math.random() * 1_000_000));
  const result = await redis.eval(RATE_SCRIPT, 1, key, String(windowMs), String(maxPerWindow), String(Date.now()), jitter);
  return Number(result) === 1;
}
