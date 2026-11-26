import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { wa, _test as waIndexTest, shutdown } from '../../src/modules/whatsapp/index';
import { waState } from '../../src/modules/whatsapp/state';
import * as outbound from '../../src/modules/whatsapp/outbound';
import * as db from '../../src/db/database';
import {
  _test as utilTest,
  armPairingWaitAlert,
  clearPairingWaitTimer,
  exhaustedCooldownDelayMs,
  getAuthDir,
  getPairingPhone,
  getSessionId,
  nextReconnectAction,
  normalizePairingPhone,
  outboundJitterMs,
  phoneToJid,
  jidToPhone,
  postAlert,
  reconnectDelayMs,
  shouldRequestPairingCode,
  sleep,
} from '../../src/modules/whatsapp/util';
import { _test as cooldownTest } from '../../src/infra/failure-alert-cooldown';
import { env } from '../../src/config/env';

const PN = '6281234567890@s.whatsapp.net';

function clearWaTimers(): void {
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  if (waState.pairingWaitTimer) clearTimeout(waState.pairingWaitTimer);
  waState.reconnectTimer = null;
  waState.pairingWaitTimer = null;
}

beforeEach(() => {
  waState.isReady = false;
  waState.sock = null;
  waState.readyCallbacks.clear();
  waState.messageCallbacks.clear();
  waState.lastQr = null;
  waState.lastPairingCode = null;
  waState.reconnectAttempts = 0;
  clearWaTimers();
});

afterEach(() => {
  clearWaTimers();
  utilTest.setAlertOverride(null);
  cooldownTest.setRedisOverride(null);
  outbound.setSendMessageOverride(null);
  vi.restoreAllMocks();
});

test('phone and jid helpers normalize Indonesian numbers', () => {
  assert.equal(normalizePairingPhone(''), null);
  assert.equal(normalizePairingPhone('081234567890'), '6281234567890');
  assert.equal(phoneToJid('6281'), '6281@s.whatsapp.net');
  assert.equal(phoneToJid(PN), PN);
  assert.equal(jidToPhone(PN), '6281234567890');
  assert.equal(jidToPhone('081234567890@s.whatsapp.net'), '6281234567890');
  assert.equal(jidToPhone('6281234567890:12@s.whatsapp.net'), '6281234567890');
});

test('reconnectDelayMs grows with attempts and nextReconnectAction gates cooldown', () => {
  waState.reconnectAttempts = 3;
  assert.equal(reconnectDelayMs(), 60_000);
  assert.equal(nextReconnectAction({ attempts: 0, busy: false, cooldown: false }), 'fast');
  assert.equal(nextReconnectAction({ attempts: 1, busy: true, cooldown: false }), 'skip');
  assert.equal(nextReconnectAction({ attempts: 8, busy: false, cooldown: false }), 'cooldown');
  assert.equal(nextReconnectAction({ attempts: 99, busy: false, cooldown: true }), 'skip');
  assert.ok(exhaustedCooldownDelayMs(() => 0.5) >= 15 * 60 * 1000);
  assert.ok(exhaustedCooldownDelayMs(() => -1) >= 15 * 60 * 1000);
  assert.ok(exhaustedCooldownDelayMs(() => 2) > exhaustedCooldownDelayMs(() => 0));
});

test('session helpers and pairing wait no-op when already ready', () => {
  assert.ok(getAuthDir().includes('.baileys_auth') || getAuthDir().length > 0);
  assert.equal(typeof getSessionId(), 'string');
  waState.isReady = true;
  armPairingWaitAlert();
  assert.equal(waState.pairingWaitTimer, null);
  waState.isReady = false;
  armPairingWaitAlert();
  const first = waState.pairingWaitTimer;
  armPairingWaitAlert();
  assert.equal(waState.pairingWaitTimer, first);
  clearPairingWaitTimer();
});

test('postAlert returns immediately without a webhook URL', async () => {
  utilTest.setAlertOverride({
    url: '  ',
    cooldownMs: 1,
    fetchImpl: (async () => {
      throw new Error('should not fetch');
    }) as typeof fetch,
  });
  await postAlert('logged_out', 'silent');
});

test('outboundJitterMs stays within configured jitter bound', () => {
  const jitter = outboundJitterMs();
  assert.ok(jitter >= 0);
  assert.ok(jitter <= Math.max(0, env.OUTBOUND_JITTER_MS));
});

test('onReady and onMessage invoke and unregister callbacks', async () => {
  let readyCount = 0;
  const offReady = wa.onReady(() => {
    readyCount += 1;
  });
  await waState.readyCallbacks.forEach(async (cb) => cb());
  assert.equal(readyCount, 1);
  offReady();
  assert.equal(waState.readyCallbacks.size, 0);

  let msgCount = 0;
  const offMsg = wa.onMessage(async () => {
    msgCount += 1;
  });
  assert.equal(waState.messageCallbacks.size, 1);
  offMsg();
  assert.equal(waState.messageCallbacks.size, 0);
  assert.equal(msgCount, 0);
});

test('sendToAdmins fans out to primary admin and DB admins', async () => {
  const sends: string[] = [];
  outbound.setSendMessageOverride(async (phone, text) => {
    sends.push(`${phone}:${String(text)}`);
    return null;
  });
  vi.spyOn(db, 'getAllAdmins').mockResolvedValue([{ phone: '628999', name: 'A' } as never]);
  await wa.sendToAdmins('broadcast ping');
  assert.ok(sends.length >= 1);
  assert.ok(sends.some((s) => s.startsWith('628999:')));
});

test('sendStatus posts to active users when socket is ready', async () => {
  const statusCalls: unknown[] = [];
  waState.isReady = true;
  waState.sock = {
    sendMessage: async (...args: unknown[]) => {
      statusCalls.push(args);
      return { key: { id: 'st-1' } };
    },
  } as never;
  vi.spyOn(db, 'getAllActiveUsers').mockResolvedValue([
    { phone: '628111', name: 'U', isActive: true, role: 'user' } as never,
  ]);
  const result = await wa.sendStatus('status text');
  assert.ok(result);
  assert.equal(statusCalls.length, 1);
  assert.equal((statusCalls[0] as unknown[])[0], 'status@broadcast');
});

test('sendStatus returns null when disconnected or send fails', async () => {
  assert.equal(await wa.sendStatus('x'), null);
  waState.isReady = true;
  waState.sock = { sendMessage: async () => { throw new Error('down'); } } as never;
  vi.spyOn(db, 'getAllActiveUsers').mockResolvedValue([{ phone: '628111' } as never]);
  assert.equal(await wa.sendStatus('x'), null);
});

test('isRegisteredUser checks onWhatsApp and surfaces errors as null', async () => {
  assert.equal(await wa.isRegisteredUser('6281'), null);
  waState.isReady = true;
  waState.sock = {
    onWhatsApp: async () => [{ exists: true, jid: phoneToJid('6281') }],
  } as never;
  assert.equal(await wa.isRegisteredUser('6281'), true);
  waState.sock = { onWhatsApp: async () => { throw new Error('lookup'); } } as never;
  assert.equal(await wa.isRegisteredUser('6281'), null);
});

test('getters expose pairing, QR, depth, and generation test seam', () => {
  waState.lastQr = 'qr-data';
  waState.lastQrGeneratedAt = '2026-01-01T00:00:00.000Z';
  waState.lastPairingCode = 'ABCD';
  waState.outboundQueue.push(() => {});
  assert.equal(wa.getIsReady(), false);
  assert.ok(wa.getQr().qr);
  assert.ok(wa.getPairingStatus().enabled === shouldRequestPairingCode() || !shouldRequestPairingCode());
  assert.equal(wa.getOutboundQueueDepth(), 1);
  assert.equal(typeof waIndexTest.getSocketGeneration(), 'number');
  assert.equal(getPairingPhone() === null || typeof getPairingPhone() === 'string', true);
});

test('shutdown clears listeners, socket, and timers', async () => {
  const removed: string[] = [];
  waState.sock = {
    ev: {
      removeAllListeners: (ev: string) => {
        removed.push(ev);
      },
    },
    end: () => {},
  } as never;
  waState.reconnectTimer = setTimeout(() => {}, 60_000);
  await shutdown();
  assert.equal(waState.sock, null);
  assert.equal(waState.isReady, false);
  assert.ok(removed.includes('connection.update'));
});

test('armPairingWaitAlert fires once after the wait window', async () => {
  vi.useFakeTimers();
  const bodies: string[] = [];
  utilTest.setAlertOverride({
    url: 'https://alerts.example.test/hook',
    cooldownMs: 60_000,
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response('ok');
    }) as typeof fetch,
  });
  cooldownTest.setRedisOverride({
    async set(key, _value, _px, _ttl, _nx) {
      if (key.includes('pairing_wait')) return 'OK';
      return 'OK';
    },
  });
  armPairingWaitAlert();
  assert.ok(waState.pairingWaitTimer);
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? '', /pairing_wait/);
  clearPairingWaitTimer();
  vi.useRealTimers();
});

test('postAlert skips fetch when cooldown not acquired', async () => {
  let calls = 0;
  utilTest.setAlertOverride({
    url: 'https://alerts.example.test/hook',
    cooldownMs: 60_000,
    fetchImpl: (async () => {
      calls += 1;
      return new Response('ok');
    }) as typeof fetch,
  });
  cooldownTest.setRedisOverride({
    async set() {
      return null;
    },
  });
  await postAlert('logged_out', 'no spam');
  assert.equal(calls, 0);
});

test('sleep resolves after the delay', async () => {
  vi.useFakeTimers();
  let done = false;
  void sleep(50).then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(50);
  assert.equal(done, true);
  vi.useRealTimers();
});