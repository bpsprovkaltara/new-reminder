import os from 'node:os';
import { getRedisConnection, REDIS_KEY_PREFIX } from './redis';

/**
 * Exclusive owner lock for a WhatsApp session: only the process holding it may open a
 * Baileys socket. A rolling deploy starts the new container beside the old one; the new
 * one waits here until the old one releases the lock on shutdown (or it expires TTL_MS
 * after the old process dies). wa:import-browser reads it to refuse a live session.
 *
 * Pattern mirrors scheduler-lock.ts.
 */
const TTL_MS = 30_000;
const REFRESH_MS = 10_000;
const WAIT_POLL_MS = 2_000;
const WAIT_LOG_EVERY_MS = 60_000;

// `host:pid` names the owner in wa:import-browser's refusal. In one container only one
// process runs, so a restart reusing pid 1 may take over its own stale lock.
const ownerId = `${os.hostname()}:${process.pid}`;

/** Minimal Redis surface used by this module (for unit tests). */
export type WaOwnerRedis = {
  set(key: string, value: string, mode: 'PX', ttlMs: number, nx: 'NX'): Promise<'OK' | null>;
  get(key: string): Promise<string | null>;
  eval(script: string, numKeys: number, key: string, arg1: string, arg2?: string): Promise<number>;
};

let redisOverride: WaOwnerRedis | null = null;
const redis = (): WaOwnerRedis => redisOverride ?? (getRedisConnection() as unknown as WaOwnerRedis);

const timers = new Map<string, NodeJS.Timeout>();
const aborted = new Set<string>();

// Redis EVAL of these constant Lua scripts; keys and values go in as parameters, never into the script.
/** Extend the TTL only while the caller still owns the lock. */
const RENEW_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end`;

/** Delete only while the caller still owns the lock. */
const RELEASE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

export function ownerKey(sessionId: string): string {
  return `${REDIS_KEY_PREFIX}whatsapp:owner:${sessionId}`;
}

/** Take the lock if it is free, or renew it if this process already holds it. */
export async function acquireSessionOwner(sessionId: string): Promise<boolean> {
  const key = ownerKey(sessionId);
  if ((await redis().set(key, ownerId, 'PX', TTL_MS, 'NX')) === 'OK') return true;
  return (await redis().eval(RENEW_LUA, 1, key, ownerId, String(TTL_MS))) === 1;
}

/** Resolve once this process owns the session; throws after releaseSessionOwner on shutdown. */
export async function waitForSessionOwner(
  sessionId: string,
  onWait: (currentOwner: string | null) => void = () => {},
): Promise<void> {
  let lastLog = 0;
  for (;;) {
    if (aborted.has(sessionId)) throw new Error('WhatsApp session owner wait aborted by shutdown');
    try {
      if (await acquireSessionOwner(sessionId)) return;
    } catch {
      // Redis unavailable: keep waiting rather than open a socket without the lock.
    }
    if (Date.now() - lastLog >= WAIT_LOG_EVERY_MS) {
      lastLog = Date.now();
      onWait(await getSessionOwner(sessionId).catch(() => null));
    }
    await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
  }
}

/**
 * Keep renewing the lock. `onLost` runs once when another process holds it (for example
 * after a Redis outage longer than TTL_MS let it expire); the caller must close its socket.
 */
export function startOwnerHeartbeat(sessionId: string, onLost: () => void): void {
  if (timers.has(sessionId)) return;
  const timer = setInterval(() => {
    void acquireSessionOwner(sessionId).then(
      (owned) => {
        if (owned || !timers.has(sessionId)) return;
        stopOwnerHeartbeat(sessionId);
        onLost();
      },
      () => {}, // Redis error: retry on the next beat; the TTL covers a short outage.
    );
  }, REFRESH_MS);
  timer.unref();
  timers.set(sessionId, timer);
}

export function stopOwnerHeartbeat(sessionId: string): void {
  const timer = timers.get(sessionId);
  if (timer) clearInterval(timer);
  timers.delete(sessionId);
}

/** Stop renewing and hand the session over immediately. Shutdown also aborts any wait, for good; a disabled bot may come back. */
export async function releaseSessionOwner(sessionId: string, { abortWait = true } = {}): Promise<void> {
  if (abortWait) aborted.add(sessionId);
  stopOwnerHeartbeat(sessionId);
  await redis().eval(RELEASE_LUA, 1, ownerKey(sessionId), ownerId);
}

/** Owner label (`host:pid`) while a live process holds the session, else null. */
export async function getSessionOwner(sessionId: string): Promise<string | null> {
  return redis().get(ownerKey(sessionId));
}

export const _test = {
  ownerId,
  TTL_MS,
  REFRESH_MS,
  setRedisOverride(client: WaOwnerRedis | null) {
    redisOverride = client;
  },
  reset() {
    for (const id of [...timers.keys()]) stopOwnerHeartbeat(id);
    aborted.clear();
  },
};
