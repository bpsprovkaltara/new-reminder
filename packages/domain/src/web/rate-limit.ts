import { env } from '../config/env';
import { REDIS_KEY_PREFIX, getRedisConnection } from '../infra/redis';

/** `scope` separates budgets: requests count together only within one scope. */
export type RateLimit = { scope: string; max: number; windowMs: number };

// Key format of @fastify/rate-limit, so the old and the new server spend one budget during a deploy or rollback (ADR 0008).
export const RATE_LIMIT_KEY_PREFIX = `${REDIS_KEY_PREFIX}fastify-rate-limit-`;

/** Shared by every route without a limit of its own. */
export const globalRateLimit: RateLimit = {
  scope: '',
  max: env.WEB_RATE_LIMIT_MAX,
  windowMs: env.WEB_RATE_LIMIT_TIME_WINDOW_MS,
};
export const loginRateLimit: RateLimit = {
  scope: 'POST/api/v1/auth/login-',
  max: env.WEB_LOGIN_RATE_MAX,
  windowMs: env.WEB_LOGIN_RATE_TIME_WINDOW_MS,
};

/** Atomic, so a crash between INCR and PEXPIRE cannot leave a counter that never resets. */
const COUNT_REQUEST = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  return {current, tonumber(ARGV[1])}
end
return {current, redis.call('PTTL', KEYS[1])}`;

/** Counts one request. A Redis failure rejects: the limit must not silently stop applying. */
export async function countRequest(
  limit: RateLimit,
  clientIp: string,
): Promise<{ exceeded: boolean; headers: Record<string, string> }> {
  const key = `${RATE_LIMIT_KEY_PREFIX}${limit.scope}${clientIp}`;
  const [current, ttlMs] = (await getRedisConnection().eval(COUNT_REQUEST, 1, key, limit.windowMs)) as [number, number];
  const exceeded = current > limit.max;
  const resetSeconds = String(Math.ceil(ttlMs / 1000));
  return {
    exceeded,
    headers: {
      'x-ratelimit-limit': String(limit.max),
      'x-ratelimit-remaining': String(Math.max(0, limit.max - current)),
      'x-ratelimit-reset': resetSeconds,
      ...(exceeded && { 'retry-after': resetSeconds }),
    },
  };
}
