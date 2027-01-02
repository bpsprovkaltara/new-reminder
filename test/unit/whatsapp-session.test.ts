import { EventEmitter } from 'node:events';
import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { Boom } from '@hapi/boom';
import { DisconnectReason, proto } from '@whiskeysockets/baileys';
import { waState, MAX_RECONNECT_ATTEMPTS, WA_ACK_ERROR_ACCOUNT_RESTRICTION } from '../../src/modules/whatsapp/state';
import {
  connectSocket,
  createClient,
  scheduleReconnect,
  clearFailedPairingCredentials,
} from '../../src/modules/whatsapp/session';
import { sendMessage } from '../../src/modules/whatsapp/outbound';
import { _test as inboundDedupTest } from '../../src/infra/inbound-message-dedup';
import { _test as alertTest } from '../../src/modules/whatsapp/util';
import * as db from '../../src/db/database';

type FakeSocket = {
  ev: EventEmitter;
  ws: { isOpen: boolean };
  user: { id: string };
  authState: { creds: { registered: boolean; pairingCode?: string; me?: unknown } };
  end: (err?: Error) => void;
  sendMessage: ReturnType<typeof vi.fn>;
  requestPairingCode: ReturnType<typeof vi.fn>;
  signalRepository: { lidMapping: { getLIDsForPNs: ReturnType<typeof vi.fn> } };
};

const hoisted = vi.hoisted(() => {
  const sockets: FakeSocket[] = [];
  const saveCreds = vi.fn(async () => {});
  const enqueueNotificationWebhook = vi.fn(async () => {});

  const makeWASocket = vi.fn(() => {
    const ev = new EventEmitter();
    const sock: FakeSocket = {
      ev,
      ws: { isOpen: true },
      user: { id: '6281111111111:1@s.whatsapp.net' },
      authState: { creds: { registered: true } },
      end: vi.fn(),
      sendMessage: vi.fn(async () => ({ key: { id: 'sent-1' } })),
      requestPairingCode: vi.fn(async () => 'PAIR-CODE'),
      signalRepository: { lidMapping: { getLIDsForPNs: vi.fn(async () => []) } },
    };
    sockets.push(sock);
    return sock;
  });

  const creds: { registered: boolean; me?: { id: string }; account?: object } = { registered: true };

  return { sockets, creds, makeWASocket, saveCreds, enqueueNotificationWebhook };
});

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    default: hoisted.makeWASocket,
    fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1015901307] as [number, number, number] })),
    fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1015901307] as [number, number, number] })),
    makeCacheableSignalKeyStore: vi.fn((keys: unknown) => keys),
  };
});

vi.mock('../../src/adapters/messaging/db-auth-state', () => ({
  useDBAuthState: vi.fn(async () => ({
    state: {
      creds: hoisted.creds,
      keys: { get: async () => ({}), set: async () => {} },
    },
    saveCreds: hoisted.saveCreds,
  })),
}));

vi.mock('../../src/infra/redis', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/infra/redis')>();
  return {
    ...orig,
    getRedisConnection: vi.fn(() => ({
      get: vi.fn(async () => null),
      set: vi.fn(async () => 'OK'),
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
  enqueueNotificationWebhook: hoisted.enqueueNotificationWebhook,
}));

vi.mock('../../src/repositories/wa-auth.repository', () => ({
  waAuthClear: vi.fn(async () => {}),
}));

vi.mock('../../src/infra/reachout-suppression', () => ({
  blockReachOut: vi.fn(async () => {}),
}));

vi.mock('../../src/infra/notification-msgid-map', () => ({
  takeNotificationMsgId: vi.fn(async (msgId: string) => (msgId === 'msg-463' ? 'notif-463' : null)),
}));


function resetWaState(): void {
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  if (waState.pairingWaitTimer) clearTimeout(waState.pairingWaitTimer);
  if (waState.zombieWatchdog) clearInterval(waState.zombieWatchdog);
  waState.sock = null;
  waState.isReady = false;
  waState.reconnectAttempts = 0;
  waState.reconnectBusy = false;
  waState.reconnectCooldown = false;
  waState.reconnectTimer = null;
  waState.readyCallbacks.clear();
  waState.messageCallbacks.clear();
  waState.socketGeneration = 0;
  waState.lastQr = null;
  waState.outboundQueue.length = 0;
  waState.outboundActive = 0;
  waState.outboundLastRunAt = 0;
}

function latestSocket(): FakeSocket {
  const sock = hoisted.sockets.at(-1);
  assert.ok(sock, 'expected a fake Baileys socket');
  return sock;
}

function boomDisconnect(code: number): { error: Boom } {
  return { error: new Boom('disconnect', { statusCode: code }) };
}

beforeEach(() => {
  vi.useRealTimers();
  vi.spyOn(db, 'getAllAdmins').mockResolvedValue([]);
  vi.spyOn(db, 'getAllActiveUsers').mockResolvedValue([]);
  vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValue(null);
  vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValue(null);
  vi.spyOn(db, 'getNotification').mockImplementation(async (id) =>
    id === 'notif-463'
      ? {
          id,
          phone: '6281234567890',
          message: 'm',
          status: 'SENT',
          callbackUrl: 'https://hooks.example.com/cb',
        }
      : null,
  );
  vi.spyOn(db, 'updateNotification').mockResolvedValue(undefined as never);
  resetWaState();
  hoisted.sockets.length = 0;
  hoisted.makeWASocket.mockClear();
  hoisted.saveCreds.mockClear();
  hoisted.enqueueNotificationWebhook.mockClear();
  const dedupKeys = new Set<string>();
  inboundDedupTest.setRedisOverride({
    set: async (key: string) => {
      if (dedupKeys.has(key)) return null;
      dedupKeys.add(key);
      return 'OK';
    },
  });
  alertTest.setAlertOverride({ url: '', cooldownMs: 60_000, fetchImpl: fetch });
});

afterEach(() => {
  resetWaState();
  inboundDedupTest.setRedisOverride(null);
  alertTest.setAlertOverride(null);
  vi.useRealTimers();
});

test('connectSocket wires creds.update and persists credentials', async () => {
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('creds.update');
  await vi.waitFor(() => assert.equal(hoisted.saveCreds.mock.calls.length, 1));
});

test('connection.update with QR stores QR state', async () => {
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: undefined, qr: 'qr-payload' });
  assert.equal(waState.lastQr, 'qr-payload');
  assert.ok(waState.lastQrGeneratedAt);
});

test('connection open marks ready, runs callbacks, and clears reconnect state', async () => {
  let ready = false;
  waState.readyCallbacks.add(() => {
    ready = true;
  });
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: 'open' });
  await vi.waitFor(() => assert.equal(waState.isReady, true));
  assert.equal(waState.reconnectAttempts, 0);
  assert.equal(waState.adminPhone, '6281111111111');
  await vi.waitFor(() => assert.equal(ready, true));
});

test('QR pairing buffers creds.update and rejects mismatched phone on default bot without persisting credentials', async () => {
  const botRow = {
    id: 'bot_default',
    name: 'Bot Utama',
    sessionId: 'default',
    phone: '6289999999999',
    status: 'active' as const,
    pairedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValue(botRow);
  vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(botRow);
  vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(null);

  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: undefined, qr: 'fresh-qr' });
  sock.ev.emit('creds.update');
  assert.equal(hoisted.saveCreds.mock.calls.length, 0, 'unverified creds must stay buffered');

  // Socket authenticates with a different phone than the bot's stored phone.
  sock.user = { id: '6281111111111:1@s.whatsapp.net' };
  sock.ev.emit('connection.update', { connection: 'open' });
  await vi.waitFor(() => assert.equal(vi.mocked(sock.end).mock.calls.length, 1));
  assert.equal(waState.isReady, false);
  assert.equal(hoisted.saveCreds.mock.calls.length, 0, 'rejected authentication must never flush creds');
});

test('QR pairing saves the credentials before the 515 restart', async () => {
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { qr: 'qr-pair' });
  sock.ev.emit('creds.update');
  await new Promise((r) => setTimeout(r, 10));
  const before = hoisted.saveCreds.mock.calls.length;
  try {
    Object.assign(hoisted.creds, { me: { id: '6281111111111:3@s.whatsapp.net' }, account: {} });
    sock.ev.emit('creds.update');
    await vi.waitFor(() => assert.equal(hoisted.saveCreds.mock.calls.length, before + 1));
  } finally {
    delete hoisted.creds.me;
    delete hoisted.creds.account;
  }
});

test('QR pairing flushes buffered creds.update after default bot phone verification succeeds', async () => {
  const botRow = {
    id: 'bot_default',
    name: 'Bot Utama',
    sessionId: 'default',
    phone: '6281111111111',
    status: 'active' as const,
    pairedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValue(botRow);
  vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(botRow);
  vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(botRow);

  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: undefined, qr: 'fresh-qr' });
  sock.ev.emit('creds.update');
  assert.equal(hoisted.saveCreds.mock.calls.length, 0);

  sock.user = { id: '6281111111111:1@s.whatsapp.net' };
  sock.ev.emit('connection.update', { connection: 'open' });
  await vi.waitFor(() => assert.equal(waState.isReady, true));
  assert.equal(hoisted.saveCreds.mock.calls.length, 1);
});

test('loggedOut disconnect clears session and does not schedule fast reconnect', async () => {
  vi.useFakeTimers();
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: 'open' });
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: boomDisconnect(DisconnectReason.loggedOut) });
  assert.equal(waState.isReady, false);
  assert.equal(waState.lastQr, null);
  vi.advanceTimersByTime(20_000);
  assert.equal(hoisted.makeWASocket.mock.calls.length, 1);
});

test('restartRequired schedules a quick reconnect', async () => {
  vi.useFakeTimers();
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: boomDisconnect(DisconnectReason.restartRequired) });
  assert.equal(waState.reconnectAttempts, 0);
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(hoisted.makeWASocket.mock.calls.length, 2);
});

test('expired QR round on an unpaired socket clears the QR and reconnects at the base delay', async () => {
  vi.useFakeTimers();
  await connectSocket();
  const sock = latestSocket();
  sock.authState.creds.registered = false;
  waState.reconnectAttempts = 5; // earlier rounds must not stretch the wait for a fresh QR
  sock.ev.emit('connection.update', { connection: undefined, qr: 'qr-payload' });
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: boomDisconnect(DisconnectReason.timedOut) });
  await vi.waitFor(() => assert.equal(waState.lastQr, null));
  assert.equal(waState.lastQrGeneratedAt, null);
  await vi.waitFor(() => assert.equal(waState.reconnectAttempts, 1));
  await vi.advanceTimersByTimeAsync(15_000);
  assert.equal(hoisted.makeWASocket.mock.calls.length, 2);
});

test('timeout on a paired socket keeps exponential backoff', async () => {
  vi.useFakeTimers();
  await connectSocket();
  const sock = latestSocket();
  waState.reconnectAttempts = 5;
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: boomDisconnect(DisconnectReason.timedOut) });
  await vi.waitFor(() => assert.equal(waState.reconnectAttempts, 6));
});

test('connectionLost schedules exponential reconnect', async () => {
  vi.useFakeTimers();
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: boomDisconnect(DisconnectReason.connectionLost) });
  scheduleReconnect();
  assert.equal(waState.reconnectAttempts, 1);
  assert.ok(waState.reconnectTimer);
});

test('reconnect exhausted arms cooldown then retries with reset attempts', async () => {
  vi.useFakeTimers();
  waState.reconnectAttempts = MAX_RECONNECT_ATTEMPTS;
  scheduleReconnect();
  assert.equal(waState.reconnectCooldown, true);
  await vi.advanceTimersByTimeAsync(16 * 60 * 1000);
  assert.equal(waState.reconnectAttempts, 0);
  assert.equal(waState.reconnectCooldown, false);
});

test('ack 463 reconciles SENT notification to FAILED and enqueues webhook', async () => {
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('messages.update', [
    {
      key: { id: 'msg-463', remoteJid: '6281234567890@s.whatsapp.net' },
      update: {
        status: proto.WebMessageInfo.Status.ERROR,
        messageStubParameters: [WA_ACK_ERROR_ACCOUNT_RESTRICTION],
      },
    },
  ]);
  await vi.waitFor(() => assert.equal(hoisted.enqueueNotificationWebhook.mock.calls.length, 1));
  const updateCalls = vi.mocked(db.updateNotification).mock.calls;
  assert.ok(updateCalls.some((c) => c[0] === 'notif-463' && c[1]?.status === 'FAILED'));
});

test('messages.upsert delivers inbound text to registered handlers once', async () => {
  const seen: string[] = [];
  waState.messageCallbacks.add(async (m) => {
    seen.push(m.body);
  });
  await connectSocket();
  const sock = latestSocket();
  sock.ev.emit('messages.upsert', {
    type: 'notify',
    messages: [
      {
        key: { id: 'in-msg-1', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false },
        message: { conversation: 'ping' },
      },
    ],
  });
  await vi.waitFor(() => assert.deepEqual(seen, ['ping']));
  sock.ev.emit('messages.upsert', {
    type: 'notify',
    messages: [
      {
        key: { id: 'in-msg-1', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false },
        message: { conversation: 'ping' },
      },
    ],
  });
  await vi.waitFor(() => assert.equal(seen.length, 1), { timeout: 500 });
});

test('stale socket generation ignores connection events from an old socket', async () => {
  await connectSocket();
  const first = latestSocket();
  waState.socketGeneration = 99;
  first.ev.emit('connection.update', { connection: 'open' });
  assert.equal(waState.isReady, false);
});

test('createClient reconnects after the initial connect failure', async () => {
  vi.useFakeTimers();
  hoisted.makeWASocket.mockImplementationOnce(() => {
    throw new Error('bootstrap failed');
  });
  createClient();
  await vi.advanceTimersByTimeAsync(15_000);
  assert.ok(hoisted.makeWASocket.mock.calls.length >= 1);
});

test('sendMessage retries transient errors then succeeds', async () => {
  vi.useFakeTimers();
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ key: { id: 'ok' } });
  waState.isReady = true;
  waState.sock = { sendMessage: send, authState: { creds: { registered: true } } } as never;
  const promise = sendMessage('6281234567890', 'hello');
  await vi.runAllTimersAsync();
  const result = await promise;
  assert.ok(result);
  assert.equal(send.mock.calls.length, 2);
});

test('sendMessage stops on non-retryable restriction without exhausting budget', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {
    throw new Boom('restricted', { statusCode: 463 });
  });
  waState.isReady = true;
  waState.sock = { sendMessage: send, authState: { creds: { registered: true } } } as never;
  const promise = sendMessage('6281234567890', 'blocked');
  await vi.runAllTimersAsync();
  const result = await promise;
  assert.equal(result, null);
  assert.equal(send.mock.calls.length, 1);
});

test('clearFailedPairingCredentials wipes unregistered pairing state', async () => {
  const sock = {
    authState: { creds: { registered: false, pairingCode: 'SECRET', me: { id: 'x' } } },
  } as never;
  waState.saveCredsRef = hoisted.saveCreds;
  await clearFailedPairingCredentials(sock);
  assert.equal(sock.authState.creds.pairingCode, undefined);
  assert.equal('me' in sock.authState.creds, false);
  assert.equal(hoisted.saveCreds.mock.calls.length, 1);
});