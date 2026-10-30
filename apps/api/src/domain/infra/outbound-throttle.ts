import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Atomic per-phone spacing for outbound WhatsApp (shared across worker processes).
 * Returns milliseconds to sleep before retrying the script; 0 means slot taken (last send timestamp updated).
 */
const RESERVE_SCRIPT = `
local key = KEYS[1]
local gap_ms = tonumber(ARGV[1])
local now_ms = tonumber(ARGV[2])
local ttl_ms = tonumber(ARGV[3])
local last_raw = redis.call('GET', key)
local last_ms = 0
if last_raw then last_ms = tonumber(last_raw) end
local elapsed = now_ms - last_ms
if last_ms > 0 and elapsed < gap_ms then
  return gap_ms - elapsed
end
redis.call('SET', key, now_ms, 'PX', ttl_ms)
return 0
`;

const KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:outbound:last:`;
/** Drop stale keys so Redis does not grow with every phone forever. */
const KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function throttleKey(phone: string): string {
  return KEY_PREFIX + Buffer.from(phone, 'utf8').toString('base64url');
}

/**
 * Enforces at least `gapMs` milliseconds since the last successful reservation for this phone
 * (same semantics as the previous in-memory Map: wait, then record "last" before send).
 */
export async function throttleOutboundPerPhone(phone: string, gapMs: number): Promise<void> {
  const redis = getRedisConnection();
  const key = throttleKey(phone);
  for (;;) {
    const now = Date.now();
    const waitMs = Number(
      await redis.eval(RESERVE_SCRIPT, 1, key, String(gapMs), String(now), String(KEY_TTL_MS)),
    );
    if (waitMs <= 0) break;
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  }
}
