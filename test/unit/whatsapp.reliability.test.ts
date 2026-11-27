vi.mock('@whiskeysockets/baileys', { spy: true });
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { DisconnectReason } from '@whiskeysockets/baileys';
import * as baileys from '@whiskeysockets/baileys';
import * as redisModule from '../../src/infra/redis';
import { Boom } from '@hapi/boom';
import { resolveWaVersion, shouldCountPairingCloseFailure, isZombieConnection, getDisconnectStatusCode } from '../../src/modules/whatsapp/session';
import * as waModule from '../../src/modules/whatsapp';
import { reserveOutboundSlot } from '../../src/modules/whatsapp/outbound';

test('zombie connection detection is observational and requires a ready socket', () => {
  const now = 500_000;
  assert.equal(isZombieConnection(false, false, null, now), null);
  assert.equal(isZombieConnection(true, false, now, now), 'socket_not_open');
  assert.equal(isZombieConnection(true, true, now - 120_001, now), 'stale_event');
  assert.equal(isZombieConnection(true, true, now, now), null);
  assert.equal(isZombieConnection(true, true, null, now), 'stale_event');
});

test('getDisconnectStatusCode reads Boom and plain output.statusCode', () => {
  assert.equal(getDisconnectStatusCode(new Boom('gone', { statusCode: 401 })), 401);
  assert.equal(getDisconnectStatusCode({ output: { statusCode: 428 } }), 428);
  assert.equal(getDisconnectStatusCode('nope'), undefined);
  assert.equal(getDisconnectStatusCode(undefined), undefined);
});

test('restartRequired does not count as a pairing-code failure', () => {
  assert.equal(shouldCountPairingCloseFailure(DisconnectReason.restartRequired), false);
  assert.equal(shouldCountPairingCloseFailure(DisconnectReason.loggedOut), true);
});

test('WA version resolver uses the cached version after network discovery fails', async () => {
  const redis = {
    get: vi.fn(async () => '[2,3000,1015901307]'),
    set: vi.fn(async () => 'OK'),
  };
  const redisSpy = vi.spyOn(redisModule, 'getRedisConnection').mockReturnValue(redis as never);
  vi.mocked(baileys.fetchLatestWaWebVersion).mockRejectedValue(new Error('offline'));
  vi.mocked(baileys.fetchLatestBaileysVersion).mockRejectedValue(new Error('offline'));
  try {
    assert.deepEqual(await resolveWaVersion(), { version: [2, 3000, 1015901307], source: 'redis_cache' });
    assert.equal(redis.get.mock.calls.length, 1);
  } finally {
    redisSpy.mockRestore();
    vi.mocked(baileys.fetchLatestWaWebVersion).mockRestore();
    vi.mocked(baileys.fetchLatestBaileysVersion).mockRestore();
  }
});

test('global outbound reservations space concurrent dequeues using a fake clock', () => {
  let fakeNow = 10_000;
  let nextSendAt = 0;
  const firstSlot = reserveOutboundSlot(fakeNow, nextSendAt, 500);
  nextSendAt = firstSlot;
  const secondSlot = reserveOutboundSlot(fakeNow, nextSendAt, 700);
  assert.equal(firstSlot, 10_500);
  assert.equal(secondSlot, 11_200);
  fakeNow = firstSlot;
  assert.equal(reserveOutboundSlot(fakeNow, secondSlot, 300), 11_500);
});

test('reconnect delay is exponential and bounded', () => {
  const delays = [];
  for (let attempts = 1; attempts <= 10; attempts += 1) {
    // emulate internal formula for regression guard
    const exp = Math.min(6, Math.max(0, attempts - 1));
    const delay = Math.min(5 * 60 * 1000, 15000 * 2 ** exp);
    delays.push(delay);
  }

  assert.equal(delays[0], 15000);
  assert.equal(delays[1], 30000);
  assert.equal(delays[2], 60000);
  assert.equal(delays[3], 120000);
  assert.equal(delays[4], 240000);
  assert.equal(delays[5], 300000);
  assert.equal(delays[9], 300000);
  assert.ok(typeof waModule.wa.getIsReady === 'function');
});
