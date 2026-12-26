import { createHash } from 'node:crypto';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';
import { operationalSettings } from '../services/operational-settings.service';

export type OutboundPriority = 'urgent' | 'normal';

/** Duration of each Wave pool window (5 minutes). */
export const WAVE_WINDOW_MS = 5 * 60 * 1000;

/** BullMQ job priority: lower numeric value runs first. */
export const PRIORITY_URGENT = 1;
export const PRIORITY_NORMAL = 10;

const MAX_WAVE_LOOKAHEAD = 288; // 24 hours of 5-minute windows
const WAVE_KEY_PREFIX = `${REDIS_KEY_PREFIX}reminder:wave-pool:`;

/**
 * Atomically claims the next available slot in a 5-minute wave window.
 * Keys are `<prefix>reminder:wave-pool:<windowIndex>` holding the allocated
 * recipient count for that window. Returns `{ waveOffset, slotInWave }` (both 0-based).
 */
const ALLOCATE_WAVE_SCRIPT = `
local prefix = ARGV[1]
local base_window = tonumber(ARGV[2])
local capacity = tonumber(ARGV[3])
local window_ms = tonumber(ARGV[4])
local max_offset = tonumber(ARGV[5])
for offset = 0, max_offset do
  local key = prefix .. tostring(base_window + offset)
  local current = tonumber(redis.call('GET', key) or '0')
  if current < capacity then
    local next_val = redis.call('INCR', key)
    local ttl_ms = (offset + 2) * window_ms
    redis.call('PEXPIRE', key, ttl_ms)
    return { offset, next_val - 1 }
  end
end
local fallback_key = prefix .. tostring(base_window + max_offset)
local next_val = redis.call('INCR', fallback_key)
redis.call('PEXPIRE', fallback_key, (max_offset + 2) * window_ms)
return { max_offset, next_val - 1 }
`;

export type WaveSlot = {
  lane: OutboundPriority;
  waveIndex: number;
  slotInWave: number;
  scheduledReleaseAtMs: number;
  delayMs: number;
  bullPriority: number;
};

/**
 * Computes jittered intra-wave release timing for a claimed slot so outbound
 * deliveries spread smoothly across each 5-minute window instead of spiking on
 * minute boundaries.
 */
export function computeWaveSlotTiming(params: {
  nowMs: number;
  waveIndex: number;
  slotInWave: number;
  waveCapacity: number;
  windowMs?: number;
  random?: () => number;
}): { scheduledReleaseAtMs: number; delayMs: number } {
  const windowMs = params.windowMs ?? WAVE_WINDOW_MS;
  const capacity = Math.max(1, params.waveCapacity);
  const rand = Math.min(0.999999, Math.max(0, (params.random ?? Math.random)()));
  const baseWindow = Math.floor(params.nowMs / windowMs);
  const windowStart = (baseWindow + params.waveIndex) * windowMs;
  const windowEnd = windowStart + windowMs;
  const effectiveStart = params.waveIndex === 0 ? Math.max(params.nowMs, windowStart) : windowStart;
  const availableSpan = Math.max(0, windowEnd - effectiveStart);
  const slotSpan = availableSpan / capacity;
  const clampedSlot = Math.min(capacity - 1, Math.max(0, params.slotInWave));
  const jitterOffset = Math.floor((clampedSlot + rand) * slotSpan);
  const scheduledReleaseAtMs = effectiveStart + jitterOffset;
  const delayMs = Math.max(0, scheduledReleaseAtMs - params.nowMs);
  return { scheduledReleaseAtMs, delayMs };
}

/**
 * Computes SLA expiration relative to the job's scheduled wave release time
 * (`wave_scheduled_at + sla_minutes`), so Wave 2+ jobs do not falsely expire
 * while waiting for their scheduled window.
 */
export function computeWaveRelativeExpiresAt(
  scheduledReleaseAtMs: number,
  slaMs: number,
): number {
  return scheduledReleaseAtMs + Math.max(0, slaMs);
}

async function resolveWaveCapacity(override?: number): Promise<number> {
  if (typeof override === 'number' && Number.isInteger(override) && override >= 1) {
    return override;
  }
  try {
    return await operationalSettings.get('antiBan.waveCapacity');
  } catch {
    return 20;
  }
}

/**
 * Allocates an outbound priority lane slot.
 * - `urgent`: zero wave delay, high BullMQ priority (`PRIORITY_URGENT`).
 * - `normal`: atomically claims a slot in the Redis-coordinated 5-minute Wave pool
 *   with jittered intra-wave delay and `PRIORITY_NORMAL`.
 */
export async function allocateWaveSlot(params: {
  priority?: OutboundPriority;
  waveCapacity?: number;
  nowMs?: number;
  windowMs?: number;
  random?: () => number;
} = {}): Promise<WaveSlot> {
  const priority: OutboundPriority = params.priority ?? 'normal';
  const nowMs = params.nowMs ?? Date.now();
  if (priority === 'urgent') {
    return {
      lane: 'urgent',
      waveIndex: 0,
      slotInWave: 0,
      scheduledReleaseAtMs: nowMs,
      delayMs: 0,
      bullPriority: PRIORITY_URGENT,
    };
  }

  const windowMs = params.windowMs ?? WAVE_WINDOW_MS;
  const capacity = await resolveWaveCapacity(params.waveCapacity);
  const baseWindow = Math.floor(nowMs / windowMs);
  const redis = getRedisConnection();
  const raw = (await redis.eval(
    ALLOCATE_WAVE_SCRIPT,
    0,
    WAVE_KEY_PREFIX,
    String(baseWindow),
    String(capacity),
    String(windowMs),
    String(MAX_WAVE_LOOKAHEAD),
  )) as [number | string, number | string];

  const waveIndex = Number(raw[0]);
  const slotInWave = Number(raw[1]);
  const { scheduledReleaseAtMs, delayMs } = computeWaveSlotTiming({
    nowMs,
    waveIndex,
    slotInWave,
    waveCapacity: capacity,
    windowMs,
    random: params.random,
  });

  return {
    lane: 'normal',
    waveIndex,
    slotInWave,
    scheduledReleaseAtMs,
    delayMs,
    bullPriority: PRIORITY_NORMAL,
  };
}

/**
 * Deterministic daily seeded shuffle (`hash(date + reminderId + phone)`) so
 * simultaneous scheduled reminder recipients rotate fairly across waves every day.
 */
export function deterministicDailyShuffle<T>(
  items: readonly T[],
  params: { date: string; reminderId: string; getPhone: (item: T) => string },
): T[] {
  return items
    .map((item) => {
      const phone = params.getPhone(item);
      const hash = createHash('sha256')
        .update(`${params.date}|${params.reminderId}|${phone}`)
        .digest('hex');
      return { item, hash, phone };
    })
    .sort((a, b) => a.hash.localeCompare(b.hash) || a.phone.localeCompare(b.phone))
    .map((entry) => entry.item);
}

/** Removes all wave-pool counters for the current `REDIS_KEY_PREFIX` (used in tests). */
export async function clearWavePoolCounters(): Promise<void> {
  const redis = getRedisConnection();
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${WAVE_KEY_PREFIX}*`, 'COUNT', 200);
    cursor = next;
    if (keys.length > 0) await redis.del(...keys);
  } while (cursor !== '0');
}
