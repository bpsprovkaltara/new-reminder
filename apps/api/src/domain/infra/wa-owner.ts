import os from 'node:os';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Liveness marker for the process that owns a WhatsApp session, so offline tools
 * (wa:import-browser) can refuse to swap credentials under a running socket.
 */
const TTL_MS = 30_000;
const REFRESH_MS = 10_000;
const timers = new Map<string, NodeJS.Timeout>();

export function ownerKey(sessionId: string): string {
  return `${REDIS_KEY_PREFIX}whatsapp:owner:${sessionId}`;
}

/** Idempotent; the key expires TTL_MS after the process stops refreshing it. */
export function startOwnerHeartbeat(sessionId: string): void {
  if (timers.has(sessionId)) return;
  const beat = () =>
    void getRedisConnection()
      .set(ownerKey(sessionId), `${os.hostname()}:${process.pid}`, 'PX', TTL_MS)
      .catch(() => {});
  beat();
  const timer = setInterval(beat, REFRESH_MS);
  timer.unref();
  timers.set(sessionId, timer);
}

export function stopOwnerHeartbeat(sessionId: string): void {
  const timer = timers.get(sessionId);
  if (timer) clearInterval(timer);
  timers.delete(sessionId);
}

/** Owner label (`host:pid`) while a live process holds the session, else null. */
export async function getSessionOwner(sessionId: string): Promise<string | null> {
  return getRedisConnection().get(ownerKey(sessionId));
}
