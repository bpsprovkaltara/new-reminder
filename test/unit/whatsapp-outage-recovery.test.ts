import { EventEmitter } from 'node:events';
import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { Boom } from '@hapi/boom';
import { DisconnectReason } from '@whiskeysockets/baileys';
import { waState, POST_CONNECT_SYNC_DELAY_MS } from '../../src/modules/whatsapp/state';
import { connectSocket } from '../../src/modules/whatsapp/session';
import { setSendMessageOverride } from '../../src/modules/whatsapp/outbound';
import { _test as alertTest } from '../../src/modules/whatsapp/util';
import * as db from '../../src/db/database';

type FakeSocket = {
  ev: EventEmitter;
  ws: { isOpen: boolean };
  user: { id: string };
  authState: { creds: { registered: boolean } };
  end: (err?: Error) => void;
  sendMessage: ReturnType<typeof vi.fn>;
  signalRepository: { lidMapping: { getLIDsForPNs: ReturnType<typeof vi.fn> } };
};

const hoisted = vi.hoisted(() => {
  process.env.PRIMARY_ADMIN = '';
  process.env.ADMIN_NUMBERS = '';
  const sockets: FakeSocket[] = [];
  const redisStore = new Map<string, string>();
  const settings = { minOutageMinutes: 30 };
  const makeWASocket = vi.fn(() => {
    const sock: FakeSocket = {
      ev: new EventEmitter(),
      ws: { isOpen: true },
      user: { id: '6281111111111:1@s.whatsapp.net' },
      authState: { creds: { registered: true } },
      end: vi.fn(),
      sendMessage: vi.fn(async () => ({ key: { id: 'sent-1' } })),
      signalRepository: { lidMapping: { getLIDsForPNs: vi.fn(async () => []) } },
    };
    sockets.push(sock);
    return sock;
  });
  return { sockets, redisStore, settings, makeWASocket };
});

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    default: hoisted.makeWASocket,
    fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1] as [number, number, number] })),
    fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1] as [number, number, number] })),
    makeCacheableSignalKeyStore: vi.fn((keys: unknown) => keys),
  };
});
vi.mock('../../src/adapters/messaging/db-auth-state', () => ({
  useDBAuthState: vi.fn(async () => ({
    state: { creds: { registered: true }, keys: { get: async () => ({}), set: async () => {} } },
    saveCreds: vi.fn(async () => {}),
  })),
}));
vi.mock('../../src/infra/redis', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/infra/redis')>();
  return {
    ...orig,
    getRedisConnection: vi.fn(() => ({
      get: vi.fn(async (k: string) => hoisted.redisStore.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => {
        hoisted.redisStore.set(k, v);
        return 'OK';
      }),
    })),
  };
});
vi.mock('../../src/queues/reminder-queue', () => ({
  resumeReminderWorker: vi.fn(async () => {}),
  pauseReminderWorker: vi.fn(async () => {}),
}));
vi.mock('../../src/queues/notification-queue', () => ({
  resumeNotificationWorker: vi.fn(async () => {}),
  pauseNotificationWorker: vi.fn(async () => {}),
  enqueueNotificationWebhook: vi.fn(async () => {}),
}));
vi.mock('../../src/repositories/wa-auth.repository', () => ({ waAuthClear: vi.fn(async () => {}) }));
vi.mock('../../src/infra/reachout-suppression', () => ({ blockReachOut: vi.fn(async () => {}) }));
vi.mock('../../src/infra/notification-msgid-map', () => ({ takeNotificationMsgId: vi.fn(async () => null) }));
vi.mock('../../src/services/operational-settings.service', () => ({
  operationalSettings: {
    get: vi.fn(async (key: string) => {
      if (key === 'botHealth.minOutageMinutes') return hoisted.settings.minOutageMinutes;
      throw new Error(`unexpected setting ${key}`);
    }),
  },
}));

const ADMIN = '6280000000001';
const MINUTE = 60_000;
const sent: Array<{ phone: string; text: string }> = [];

function latestSocket(): FakeSocket {
  const sock = hoisted.sockets.at(-1);
  assert.ok(sock);
  return sock;
}

async function openSession(): Promise<FakeSocket> {
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: 'open' });
  await vi.advanceTimersByTimeAsync(0);
  return sock;
}

async function dropSession(sock: FakeSocket): Promise<void> {
  sock.ev.emit('connection.update', {
    connection: 'close',
    lastDisconnect: { error: new Boom('lost', { statusCode: DisconnectReason.connectionLost }) },
  });
  await vi.advanceTimersByTimeAsync(0);
}

/** Let the post-connect settling delay and the admin-notification pacing run. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(POST_CONNECT_SYNC_DELAY_MS + 5_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
  sent.length = 0;
  hoisted.sockets.length = 0;
  hoisted.redisStore.clear();
  hoisted.settings.minOutageMinutes = 30;
  vi.spyOn(db, 'getAllAdmins').mockResolvedValue([{ phone: ADMIN } as never]);
  vi.spyOn(db, 'getAllActiveUsers').mockResolvedValue([]);
  vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValue(null);
  vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValue(null);
  setSendMessageOverride(async (phone, content) => {
    sent.push({ phone, text: String(content) });
    return { key: { id: 'x' } };
  });
  alertTest.setAlertOverride({ url: '', cooldownMs: 60_000, fetchImpl: fetch });
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  waState.reconnectTimer = null;
  waState.reconnectBusy = false;
  waState.reconnectAttempts = 0;
  waState.isReady = false;
  waState.disconnectedAt = null;
  waState.lastReadyAt = null;
  waState.socketGeneration = 0;
  waState.readyCallbacks.clear();
});

afterEach(() => {
  setSendMessageOverride(null);
  alertTest.setAlertOverride(null);
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  if (waState.zombieWatchdog) clearInterval(waState.zombieWatchdog);
  waState.zombieWatchdog = null;
  waState.reconnectTimer = null;
  waState.isReady = false;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('a routine reconnect stays silent on administrator phones', async () => {
  const first = await openSession();
  await settle();
  await dropSession(first);
  assert.deepEqual(sent, [], 'no "bot stopped" message on disconnect');

  vi.setSystemTime(Date.now() + 2 * MINUTE);
  await openSession();
  await settle();
  assert.deepEqual(sent, []);
});

test('an outage at least as long as the threshold sends one recovery notice with its duration', async () => {
  const first = await openSession();
  await settle();
  await dropSession(first);

  vi.setSystemTime(Date.now() + 31 * MINUTE);
  await openSession();
  await settle();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.phone, ADMIN);
  assert.match(sent[0]?.text ?? '', /31 menit/);
});

test('an outage just under the threshold is silent', async () => {
  const first = await openSession();
  await settle();
  await dropSession(first);
  vi.setSystemTime(Date.now() + 29 * MINUTE);
  await openSession();
  await settle();
  assert.deepEqual(sent, []);
});

test('a minimum outage of 0 disables recovery notices completely', async () => {
  hoisted.settings.minOutageMinutes = 0;
  const first = await openSession();
  await settle();
  await dropSession(first);
  vi.setSystemTime(Date.now() + 5 * 60 * MINUTE);
  await openSession();
  await settle();
  assert.deepEqual(sent, []);
});

test('a configured threshold applies live: raising it silences an outage that would have notified', async () => {
  hoisted.settings.minOutageMinutes = 120;
  const first = await openSession();
  await settle();
  await dropSession(first);
  vi.setSystemTime(Date.now() + 90 * MINUTE);
  await openSession();
  await settle();
  assert.deepEqual(sent, []);
});

test('downtime across a process restart is measured from the last heartbeat', async () => {
  const first = await openSession();
  await settle();
  // Process dies while ready: no close event, only the heartbeat in Redis survives.
  first.ev.removeAllListeners();
  waState.isReady = false;
  waState.disconnectedAt = null;
  waState.lastReadyAt = null;
  waState.socketGeneration = 0;

  vi.setSystemTime(Date.now() + 50 * MINUTE);
  await openSession();
  await settle();

  assert.equal(sent.length, 1);
  assert.match(sent[0]?.text ?? '', /50 menit/);
});

test('dropping again before the notice fires keeps the whole outage for the next recovery', async () => {
  const first = await openSession();
  await settle();
  await dropSession(first);
  vi.setSystemTime(Date.now() + 40 * MINUTE);

  const second = await openSession();
  // Flaps again before the post-connect settling delay elapses.
  await vi.advanceTimersByTimeAsync(2_000);
  await dropSession(second);
  await settle();
  assert.deepEqual(sent, [], 'no notice while the session is down again');

  vi.setSystemTime(Date.now() + 2 * MINUTE);
  await openSession();
  await settle();
  assert.equal(sent.length, 1);
  // 40m + 2s + settle(30s) + 2m = 42m 32s -> rounds to 43 menit.
  assert.match(sent[0]?.text ?? '', /43 menit/);
});

test('the very first connection has no outage to report', async () => {
  await openSession();
  await settle();
  assert.deepEqual(sent, []);
});
