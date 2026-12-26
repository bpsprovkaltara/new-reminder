import { env } from '../config/env';
import { logWhatsapp as logger } from '../logger';
import { waState } from '../modules/whatsapp/state';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Persistent record of when the WhatsApp session was last known ready and when it last dropped.
 * Kept in Redis (and mirrored in `waState`) so an outage that spans a process restart is still
 * measured, and so routine WebSocket rotations can be told apart from real outages.
 */
const READY_KEY = `${REDIS_KEY_PREFIX}whatsapp:${env.BAILEYS_SESSION_ID || 'default'}:last-ready-at`;
const DISCONNECT_KEY = `${REDIS_KEY_PREFIX}whatsapp:${env.BAILEYS_SESSION_ID || 'default'}:disconnected-at`;

async function readMs(key: string): Promise<number | null> {
  try {
    const raw = await getRedisConnection().get(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function writeMs(key: string, value: number | null): Promise<void> {
  try {
    // Only get/set: an empty string stands for "cleared".
    await getRedisConnection().set(key, value === null ? '' : String(value));
  } catch (error) {
    logger.warn({ error, key: key.split(':').pop() }, '[WhatsApp] could not persist connection state');
  }
}

/** A previously ready session dropped. The earliest unrecovered drop wins, so failed reconnects do not shorten an outage. */
export async function noteDisconnected(now = Date.now()): Promise<void> {
  if (waState.disconnectedAt !== null) return;
  const persisted = await readMs(DISCONNECT_KEY);
  waState.disconnectedAt = persisted !== null && persisted <= now ? persisted : now;
  if (persisted === null) await writeMs(DISCONNECT_KEY, waState.disconnectedAt);
}

/**
 * The session became ready. Returns how long it was down (null when there is nothing to compare,
 * e.g. the very first connection) and clears the drop marker. The downtime of a process that
 * restarted is measured from its last heartbeat.
 */
export async function noteReady(now = Date.now()): Promise<{ outageMs: number | null; startedAt: number | null }> {
  const startedAt = waState.disconnectedAt ?? (await readMs(DISCONNECT_KEY)) ?? (await readMs(READY_KEY));
  waState.disconnectedAt = null;
  waState.lastReadyAt = now;
  await Promise.all([writeMs(DISCONNECT_KEY, null), writeMs(READY_KEY, now)]);
  return { outageMs: startedAt === null ? null : Math.max(0, now - startedAt), startedAt };
}

/** Put an outage start back (e.g. the session dropped again before the recovery notice fired). */
export async function restoreDisconnected(startedAt: number): Promise<void> {
  if (waState.disconnectedAt !== null && waState.disconnectedAt <= startedAt) return;
  waState.disconnectedAt = startedAt;
  await writeMs(DISCONNECT_KEY, startedAt);
}

/** Heartbeat while ready so a crash (no close event) is still measurable on the next start. */
export async function touchReady(now = Date.now()): Promise<void> {
  waState.lastReadyAt = now;
  await writeMs(READY_KEY, now);
}

export function formatOutageDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} menit`;
  return minutes === 0 ? `${hours} jam` : `${hours} jam ${minutes} menit`;
}
