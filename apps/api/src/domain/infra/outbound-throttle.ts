import { env } from '../config/env';
import * as db from '../db/database';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';
import { operationalSettings } from '../services/operational-settings.service';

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

export type PerPhoneThrottleConfig = {
  perPhoneMinMs: number;
  perPhoneJitterMs: number;
  perPhoneTrustedMinMs: number;
  perPhoneTrustedJitterMs: number;
};

function throttleKey(phone: string): string {
  return KEY_PREFIX + Buffer.from(phone, 'utf8').toString('base64url');
}

/**
 * Determines whether a user qualifies as a `Verified contact` for the faster
 * trusted per-number spacing profile. Supports T2's `contactTrust` column once
 * present on `User` while gracefully falling back to interaction history.
 */
export function isVerifiedContact(
  user: { contactTrust?: string | null } | null | undefined,
  hasInteraction?: boolean,
): boolean {
  if (user && typeof user.contactTrust === 'string') {
    return user.contactTrust === 'verified';
  }
  return Boolean(hasInteraction);
}

/** Computes randomized per-phone spacing (ms) for default vs trusted (Verified contact) profiles. */
export function computePerPhoneThrottleMs(params: {
  trusted: boolean;
  config: PerPhoneThrottleConfig;
  random?: () => number;
}): number {
  const rand = Math.min(0.999999, Math.max(0, (params.random ?? Math.random)()));
  const min = params.trusted
    ? Math.max(0, params.config.perPhoneTrustedMinMs)
    : Math.max(0, params.config.perPhoneMinMs);
  const jitter = params.trusted
    ? Math.max(0, params.config.perPhoneTrustedJitterMs)
    : Math.max(0, params.config.perPhoneJitterMs);
  if (jitter === 0) return min;
  return min + Math.floor(rand * (jitter + 1));
}

export async function resolvePerPhoneThrottleConfig(): Promise<PerPhoneThrottleConfig> {
  try {
    const ops = await operationalSettings.getAll();
    return {
      perPhoneMinMs: ops['antiBan.perPhoneMinMs'],
      perPhoneJitterMs: ops['antiBan.perPhoneJitterMs'],
      perPhoneTrustedMinMs: ops['antiBan.perPhoneTrustedMinMs'],
      perPhoneTrustedJitterMs: ops['antiBan.perPhoneTrustedJitterMs'],
    };
  } catch {
    return {
      perPhoneMinMs: env.THROTTLE_MIN_MS,
      perPhoneJitterMs: env.THROTTLE_JITTER_MS,
      perPhoneTrustedMinMs: env.THROTTLE_MIN_MS_TRUSTED,
      perPhoneTrustedJitterMs: env.THROTTLE_JITTER_MS_TRUSTED,
    };
  }
}

/**
 * Enforces at least `gapMs` milliseconds since the last successful reservation for this phone
 * (same semantics as the previous in-memory Map: wait, then record "last" before send).
 */
export async function throttleOutboundPerPhone(phone: string, gapMs: number): Promise<void> {
  if (gapMs <= 0) return;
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

/**
 * Applies live per-phone Redis spacing, choosing the faster trusted profile
 * when `trusted` is true (or when `THROTTLE_PROFILE=trusted`).
 */
export async function throttleOutboundForRecipient(
  phone: string,
  options: { trusted?: boolean } = {},
): Promise<number> {
  const config = await resolvePerPhoneThrottleConfig();
  const trusted = options.trusted ?? env.THROTTLE_PROFILE === 'trusted';
  const gapMs = computePerPhoneThrottleMs({ trusted, config });
  await throttleOutboundPerPhone(phone, gapMs);
  return gapMs;
}

/**
 * Resolves whether an outbound recipient qualifies for the faster trusted
 * per-number spacing profile (`Verified contact` or prior inbound interaction).
 */
export async function resolveTrustedRecipient(
  phone: string,
  explicit?: boolean,
): Promise<boolean> {
  if (explicit !== undefined) return explicit;
  if (env.THROTTLE_PROFILE === 'trusted') return true;
  try {
    const user = await db.getUser(phone);
    if (user && typeof (user as { contactTrust?: string }).contactTrust === 'string') {
      return isVerifiedContact(user as { contactTrust?: string });
    }
    const warm = await db.getPhonesWithInteraction([phone]);
    return warm.has(phone);
  } catch {
    return false;
  }
}

/** Resolves recipient trust and applies live per-phone Redis spacing. */
export async function throttleSend(
  phone: string,
  explicitTrusted?: boolean,
): Promise<void> {
  const trusted = await resolveTrustedRecipient(phone, explicitTrusted);
  await throttleOutboundForRecipient(phone, { trusted });
}
