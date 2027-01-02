import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { Boom } from '@hapi/boom';
import { DisconnectReason, proto } from '@whiskeysockets/baileys';

type FakeSocket = {
  ev: EventEmitter;
  ws: { isOpen: boolean };
  user: { id: string };
  authState: { creds: { registered: boolean } };
  end: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
};

const hoisted = vi.hoisted(() => {
  const sockets: FakeSocket[] = [];
  const saveCreds = vi.fn(async () => {});
  const waAuthClear = vi.fn(async () => {});
  const handleOutboundAck463 = vi.fn(async () => {});
  const ingestContacts = vi.fn();
  const waitForSessionOwner = vi.fn(async () => {});
  const startOwnerHeartbeat = vi.fn();
  const stopOwnerHeartbeat = vi.fn();
  const releaseSessionOwner = vi.fn(async (..._args: unknown[]) => {});
  const connectDefaultSocket = vi.fn(async () => ({}) as never);

  const makeWASocket = vi.fn(() => {
    const sock: FakeSocket = {
      ev: new EventEmitter(),
      ws: { isOpen: true },
      user: { id: '6282222222222:1@s.whatsapp.net' },
      authState: { creds: { registered: false } },
      end: vi.fn(),
      sendMessage: vi.fn(async () => ({ key: { id: 'msg-b-1' } })),
    };
    sockets.push(sock);
    return sock;
  });

  // What Baileys keeps in memory; a pairing fills `me` and `account`.
  const creds: { registered: boolean; me?: { id: string }; account?: object } = { registered: false };

  return {
    sockets,
    creds,
    saveCreds,
    waAuthClear,
    handleOutboundAck463,
    ingestContacts,
    waitForSessionOwner,
    startOwnerHeartbeat,
    stopOwnerHeartbeat,
    releaseSessionOwner,
    connectDefaultSocket,
    makeWASocket,
  };
});

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    default: hoisted.makeWASocket,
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

vi.mock('../../src/repositories/wa-auth.repository', () => ({
  waAuthClear: hoisted.waAuthClear,
  waAuthGet: vi.fn(async () => null),
  waAuthSet: vi.fn(async () => {}),
}));

vi.mock('../../src/infra/wa-owner', () => ({
  waitForSessionOwner: hoisted.waitForSessionOwner,
  startOwnerHeartbeat: hoisted.startOwnerHeartbeat,
  stopOwnerHeartbeat: hoisted.stopOwnerHeartbeat,
  releaseSessionOwner: hoisted.releaseSessionOwner,
}));

vi.mock('../../src/modules/whatsapp/ack463', () => ({
  handleOutboundAck463: hoisted.handleOutboundAck463,
}));

vi.mock('../../src/modules/whatsapp/lid-map', () => ({
  ingestContacts: hoisted.ingestContacts,
}));

vi.mock('../../src/modules/whatsapp/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/whatsapp/session')>();
  return {
    ...actual,
    resolveWaVersion: vi.fn(async () => ({ version: [2, 3000, 1] as [number, number, number], source: 'wa_web' })),
    connectSocket: hoisted.connectDefaultSocket,
  };
});

import { env } from '../../src/config/env';
import * as db from '../../src/db/database';
import { _test as inboundDedupTest } from '../../src/infra/inbound-message-dedup';
import {
  connectBotSession,
  disconnectBotSession,
  getBotQrRuntime,
  getBotRuntimeSnapshot,
  getBotSocket,
  getManagedSession,
  isBotReady,
  listAllRuntimeSnapshots,
  shutdownAllBotSessions,
  startAllEnabledBotSessions,
} from '../../src/modules/whatsapp/registry';
import { WA_ACK_ERROR_ACCOUNT_RESTRICTION, waState } from '../../src/modules/whatsapp/state';

const BOT_B = {
  id: 'bot_secondary_1',
  name: 'Bot Sekunder',
  sessionId: 'bot_sec_sess_1',
  phone: '6282222222222',
  status: 'active' as const,
  pairedAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
};

function latestSocket(): FakeSocket {
  const sock = hoisted.sockets.at(-1);
  assert.ok(sock, 'expected fake socket');
  return sock;
}

describe('WhatsApp multi-bot registry runtime (unit)', () => {
  const prevRole = env.REMINDER_ROLE;

  beforeEach(async () => {
    vi.useRealTimers();
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    await shutdownAllBotSessions();
    hoisted.sockets.length = 0;
    delete hoisted.creds.me;
    delete hoisted.creds.account;
    hoisted.makeWASocket.mockClear();
    hoisted.saveCreds.mockClear();
    hoisted.waAuthClear.mockClear();
    hoisted.handleOutboundAck463.mockClear();
    hoisted.ingestContacts.mockClear();
    hoisted.waitForSessionOwner.mockClear();
    hoisted.startOwnerHeartbeat.mockClear();
    hoisted.stopOwnerHeartbeat.mockClear();
    hoisted.releaseSessionOwner.mockClear();
    hoisted.connectDefaultSocket.mockClear();
    waState.sock = null;
    waState.isReady = false;
    waState.lastQr = null;
    waState.lastQrGeneratedAt = null;
    waState.lastPairingCode = null;
    waState.lastPairingPhone = null;
    waState.lastPairingGeneratedAt = null;
    waState.readyCallbacks.clear();
    waState.messageCallbacks.clear();
    const dedup = new Set<string>();
    inboundDedupTest.setRedisOverride({
      set: async (key: string) => {
        if (dedup.has(key)) return null;
        dedup.add(key);
        return 'OK';
      },
    });
  });

  afterEach(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = prevRole;
    await shutdownAllBotSessions();
    inboundDedupTest.setRedisOverride(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('enforces worker role, missing bot, disabled bot, and default-bot delegation', async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
    await assert.rejects(() => connectBotSession(BOT_B.id), /cannot open WhatsApp sessions/);
    await startAllEnabledBotSessions();
    assert.equal(hoisted.makeWASocket.mock.calls.length, 0);

    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'worker';
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => connectBotSession('missing_bot'), /not found/);

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce({ ...BOT_B, status: 'disabled' });
    await connectBotSession(BOT_B.id);
    assert.equal(hoisted.makeWASocket.mock.calls.length, 0);

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce({
      ...BOT_B,
      id: 'bot_default',
      sessionId: 'default',
    });
    await connectBotSession('bot_default');
    assert.equal(hoisted.connectDefaultSocket.mock.calls.length, 1);
  });

  test('buffers creds.update until open verification succeeds and handles contacts, ack-463, and inbound messages', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(BOT_B);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(BOT_B);

    let readyCalls = 0;
    waState.readyCallbacks.add(() => {
      readyCalls += 1;
    });
    const received: Array<{ botId?: string; body: string }> = [];
    waState.messageCallbacks.add((m) => {
      received.push({ botId: m.botId, body: m.body });
    });

    await connectBotSession(BOT_B.id);
    const sock = latestSocket();

    // QR + creds.update before open -> creds stay buffered.
    sock.ev.emit('connection.update', { connection: undefined, qr: 'qr-sec-1' });
    sock.ev.emit('creds.update');
    assert.equal(hoisted.saveCreds.mock.calls.length, 0);
    assert.equal(getBotRuntimeSnapshot(BOT_B.id).state, 'qr');
    assert.equal(getBotQrRuntime(BOT_B.id).qr, 'qr-sec-1');

    // Valid open flushes buffered creds and marks ready.
    sock.ev.emit('connection.update', { connection: 'open' });
    await vi.waitFor(() => assert.equal(isBotReady(BOT_B.id), true));
    assert.equal(hoisted.saveCreds.mock.calls.length, 1);
    assert.equal(readyCalls, 1);
    assert.equal(getBotSocket(BOT_B.id)?.isReady, true);
    assert.equal(getBotQrRuntime(BOT_B.id).connected, true);
    assert.ok(listAllRuntimeSnapshots()[BOT_B.id]?.isReady);

    // Subsequent creds.update persists immediately.
    sock.ev.emit('creds.update');
    await vi.waitFor(() => assert.equal(hoisted.saveCreds.mock.calls.length, 2));

    // Contacts & ack-463 receipts propagate botId.
    sock.ev.emit('contacts.upsert', [{ id: '628111@s.whatsapp.net', lid: '111@lid' }]);
    sock.ev.emit('contacts.update', [{ id: '628111@s.whatsapp.net', lid: '111@lid' }]);
    assert.equal(hoisted.ingestContacts.mock.calls.length, 2);
    assert.equal(hoisted.ingestContacts.mock.calls[0]?.[1], BOT_B.id);

    sock.ev.emit('messages.update', [
      {
        key: { id: 'out-463', remoteJid: '6281234567890@s.whatsapp.net' },
        update: {
          status: proto.WebMessageInfo.Status.ERROR,
          messageStubParameters: [WA_ACK_ERROR_ACCOUNT_RESTRICTION],
        },
      },
      {
        key: { id: 'out-ok', remoteJid: '6281234567890@s.whatsapp.net' },
        update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK },
      },
    ]);
    await vi.waitFor(() => assert.equal(hoisted.handleOutboundAck463.mock.calls.length, 1));
    assert.deepEqual(hoisted.handleOutboundAck463.mock.calls[0]?.[0], {
      botId: BOT_B.id,
      remoteJid: '6281234567890@s.whatsapp.net',
      msgId: 'out-463',
    });

    // Inbound messages delivered once for active bot; fromMe and disabled bot ignored.
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        { key: { id: 'm-self', remoteJid: '628123@s.whatsapp.net', fromMe: true }, message: { conversation: 'skip' } },
        { key: { id: 'm-in-1', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false }, message: { conversation: 'halo' } },
      ],
    });
    await vi.waitFor(() => assert.equal(received.length, 1));
    assert.deepEqual(received[0], { botId: BOT_B.id, body: 'halo' });

    // Disabled bot ignores inbound messages.
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce({ ...BOT_B, status: 'disabled' });
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        { key: { id: 'm-in-2', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false }, message: { conversation: 'ignored' } },
      ],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(received.length, 1);
  });

  test('saves a pairing before the 515 restart, which comes instead of open', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(BOT_B);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(BOT_B);
    await connectBotSession(BOT_B.id);
    const sock = latestSocket();

    // Asking for a pairing code sets `me` before anyone is authenticated.
    hoisted.creds.me = { id: '6282222222222@s.whatsapp.net' };
    sock.ev.emit('creds.update');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(hoisted.saveCreds.mock.calls.length, 0);

    hoisted.creds.me = { id: '6282222222222:7@s.whatsapp.net' };
    hoisted.creds.account = {};
    sock.ev.emit('creds.update');
    await vi.waitFor(() => assert.equal(hoisted.saveCreds.mock.calls.length, 1));
    assert.equal(isBotReady(BOT_B.id), false);
  });

  test('rejects another number at pairing without saving it', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(BOT_B);
    await connectBotSession(BOT_B.id);
    const sock = latestSocket();
    hoisted.creds.me = { id: '6289999999999:1@s.whatsapp.net' };
    hoisted.creds.account = {};
    sock.ev.emit('creds.update');
    await vi.waitFor(() => assert.equal(sock.end.mock.calls.length, 1));
    assert.equal(hoisted.saveCreds.mock.calls.length, 0);
    assert.equal(getManagedSession(BOT_B.id)?.lastIncident, 'phone_mismatch');
  });

  test('rejects mismatched phone on open without flushing buffered creds', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(BOT_B);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(null);

    await connectBotSession(BOT_B.id);
    const sock = latestSocket();
    sock.ev.emit('connection.update', { connection: undefined, qr: 'qr-mismatch' });
    sock.ev.emit('creds.update');
    assert.equal(hoisted.saveCreds.mock.calls.length, 0);

    sock.user = { id: '6289999999999:1@s.whatsapp.net' };
    sock.ev.emit('connection.update', { connection: 'open' });
    await vi.waitFor(() => assert.equal(sock.end.mock.calls.length, 1));
    assert.equal(isBotReady(BOT_B.id), false);
    assert.equal(hoisted.saveCreds.mock.calls.length, 0);
    assert.equal(getManagedSession(BOT_B.id)?.lastIncident, 'phone_mismatch');
    assert.equal(hoisted.stopOwnerHeartbeat.mock.calls.length, 1);
  });

  test('handles owner loss, restartRequired, loggedOut 401, reconnect backoff, and disconnect/startAll', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValue(BOT_B);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValue(BOT_B);

    await connectBotSession(BOT_B.id);
    const firstSock = latestSocket();
    // Simulate owner-lost callback passed to startOwnerHeartbeat.
    const onOwnerLost = hoisted.startOwnerHeartbeat.mock.calls.at(-1)?.[1] as (() => void) | undefined;
    assert.ok(onOwnerLost);
    onOwnerLost();
    assert.equal(getManagedSession(BOT_B.id)?.ownerLost, true);
    assert.equal(firstSock.end.mock.calls.length, 1);
    assert.ok(getManagedSession(BOT_B.id)?.reconnectTimer, 'waits for the lock again');

    // Reconnect and exercise restartRequired + loggedOut + transient disconnect.
    vi.useFakeTimers();
    await connectBotSession(BOT_B.id);
    const sock2 = latestSocket();
    sock2.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: new Boom('restart', { statusCode: DisconnectReason.restartRequired }) },
    });
    await vi.advanceTimersByTimeAsync(1_100);
    assert.ok(hoisted.makeWASocket.mock.calls.length >= 3);

    const sock3 = latestSocket();
    sock3.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: new Boom('logout', { statusCode: DisconnectReason.loggedOut }) },
    });
    await vi.advanceTimersByTimeAsync(10);
    assert.equal(getManagedSession(BOT_B.id)?.loggedOut, true);
    assert.equal(hoisted.waAuthClear.mock.calls.length, 1);
    assert.equal(getBotRuntimeSnapshot(BOT_B.id).state, 'logged_out');

    // Transient disconnect -> exponential backoff & cooldown.
    await connectBotSession(BOT_B.id);
    const sock4 = latestSocket();
    const managed = getManagedSession(BOT_B.id)!;
    managed.reconnectAttempts = 8;
    sock4.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: new Boom('lost', { statusCode: DisconnectReason.connectionLost }) },
    });
    assert.equal(managed.reconnectCooldown, true);
    assert.equal(managed.lastIncident, 'reconnect_exhausted');

    // Disconnect default & secondary bots + startAllEnabledBotSessions.
    waState.isReady = true;
    await disconnectBotSession('bot_default');
    assert.equal(waState.isReady, false);
    assert.equal(getBotSocket('unknown_bot'), null);
    assert.equal(getBotQrRuntime('unknown_bot').connected, false);
    assert.equal(getBotRuntimeSnapshot('unknown_bot').state, 'connecting');
    assert.equal(getBotSocket('bot_default')?.isReady, false);
    assert.equal(getBotQrRuntime('bot_default').connected, false);

    await disconnectBotSession(BOT_B.id);
    assert.equal(hoisted.releaseSessionOwner.mock.calls.length, 1);
    assert.deepEqual(hoisted.releaseSessionOwner.mock.calls[0], [BOT_B.sessionId, { abortWait: false }]);

    vi.useRealTimers();
    vi.spyOn(db, 'listWhatsappBots').mockResolvedValue([
      { ...BOT_B, id: 'bot_default', sessionId: 'default' },
      { ...BOT_B, id: 'bot_disabled', sessionId: 'sess_dis', status: 'disabled' },
      BOT_B,
    ]);
    await startAllEnabledBotSessions();
    await vi.waitFor(() => assert.ok(getManagedSession(BOT_B.id)?.sock !== null));
  });
});
