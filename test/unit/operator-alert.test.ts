import assert from 'node:assert/strict';
import { afterEach, describe, it, vi } from 'vitest';
import { operationalSettings } from '../../src/services/operational-settings.service';
import {
  tryAcquireOperatorAlertCooldown,
  _test as cooldownTest,
  type FailureAlertRedis,
} from '../../src/infra/failure-alert-cooldown';
import { scheduleReconnect, recordPairingCodeFailure, requestPairingCodeForSocket } from '../../src/modules/whatsapp/session';
import { MAX_RECONNECT_ATTEMPTS, waState } from '../../src/modules/whatsapp/state';
import {
  ALERT_FETCH_TIMEOUT_MS,
  exhaustedCooldownDelayMs,
  nextReconnectAction,
  postAlert,
  _test as alertTest,
} from '../../src/modules/whatsapp/util';

function createMemoryRedis(): FailureAlertRedis {
  const store = new Map<string, { value: string; expiresAt: number }>();

  function alive(key: string): boolean {
    const row = store.get(key);
    if (!row) return false;
    if (row.expiresAt <= Date.now()) {
      store.delete(key);
      return false;
    }
    return true;
  }

  return {
    async set(key, value, _px, ttlMs, _nx) {
      if (alive(key)) return null;
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return 'OK';
    },
  };
}

function clearReconnectState(): void {
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  if (waState.pairingWaitTimer) clearTimeout(waState.pairingWaitTimer);
  waState.reconnectTimer = null;
  waState.pairingWaitTimer = null;
  waState.reconnectBusy = false;
  waState.reconnectCooldown = false;
  waState.reconnectAttempts = 0;
  waState.pairingCodeFailures = 0;
  waState.lastQr = null;
  waState.sock = null;
}

describe('operator alert cooldown', () => {
  afterEach(() => {
    cooldownTest.setRedisOverride(null);
  });

  it('dedupes one kind and still allows another', async () => {
    cooldownTest.setRedisOverride(createMemoryRedis());
    assert.equal(await tryAcquireOperatorAlertCooldown('logged_out', 60_000), true);
    assert.equal(await tryAcquireOperatorAlertCooldown('logged_out', 60_000), false);
    assert.equal(await tryAcquireOperatorAlertCooldown('reachout_restricted', 60_000), true);
  });

  it('rejects a kind that could carry a phone', async () => {
    cooldownTest.setRedisOverride(createMemoryRedis());
    assert.equal(await tryAcquireOperatorAlertCooldown('628123', 60_000), false);
  });
});

describe('reconnect policy', () => {
  it('spends the fast budget, then one cooldown, and does not exit', () => {
    assert.equal(nextReconnectAction({ attempts: 0, busy: false, cooldown: false }), 'fast');
    assert.equal(nextReconnectAction({ attempts: 3, busy: true, cooldown: false }), 'skip');
    assert.equal(
      nextReconnectAction({ attempts: MAX_RECONNECT_ATTEMPTS, busy: false, cooldown: false }),
      'cooldown',
    );
    assert.equal(
      nextReconnectAction({ attempts: MAX_RECONNECT_ATTEMPTS, busy: true, cooldown: true }),
      'skip',
    );
  });

  it('bounds the exhausted delay at 15 minutes plus at most 1 minute of jitter', () => {
    assert.equal(exhaustedCooldownDelayMs(() => 0), 15 * 60 * 1000);
    assert.equal(exhaustedCooldownDelayMs(() => 1), 15 * 60 * 1000 + 60_001);
    assert.equal(exhaustedCooldownDelayMs(() => 2), 15 * 60 * 1000 + 60_001);
  });
});

describe('postAlert', () => {
  afterEach(() => {
    alertTest.setAlertOverride(null);
    cooldownTest.setRedisOverride(null);
    clearReconnectState();
  });

  it('alerts after three pairing failures and keeps the socket-independent QR path available', async () => {
    cooldownTest.setRedisOverride(createMemoryRedis());
    const bodies: string[] = [];
    alertTest.setAlertOverride({
      url: 'https://alerts.example.test/hook',
      cooldownMs: 60_000,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
    });
    const fakeSocket = {
      authState: { creds: { registered: false, pairingCode: 'sensitive' } },
    } as unknown as import('@whiskeysockets/baileys').WASocket;
    waState.pairingCodeFailures = 0;
    waState.lastQr = 'qr-data-held-in-state';

    await recordPairingCodeFailure(fakeSocket);
    await recordPairingCodeFailure(fakeSocket);
    assert.equal(bodies.length, 0);
    await recordPairingCodeFailure(fakeSocket);

    assert.equal(waState.pairingCodeFailures, 3);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0]?.includes('sensitive'), false);
    assert.match(bodies[0] ?? '', /pairing_wait/);
    assert.equal(fakeSocket.authState.creds.pairingCode, undefined);
    assert.equal(waState.lastQr, 'qr-data-held-in-state');
    let pairingRequests = 0;
    waState.sock = {
      authState: { creds: { registered: false } },
      requestPairingCode: async () => {
        pairingRequests += 1;
        return 'never-requested';
      },
    } as unknown as import('@whiskeysockets/baileys').WASocket;
    waState.socketGeneration = 88;
    await requestPairingCodeForSocket(88);
    assert.equal(pairingRequests, 0);
    waState.sock = null;
  });

  it('does not call the network when the webhook is unset', async () => {
    let called = 0;
    alertTest.setAlertOverride({
      url: '',
      cooldownMs: 60_000,
      fetchImpl: (async () => {
        called += 1;
        return new Response('ok');
      }) as unknown as typeof fetch,
    });
    await postAlert('logged_out', 'session ended');
    assert.equal(called, 0);
  });

  it('posts kind without a phone and retries once', async () => {
    cooldownTest.setRedisOverride(createMemoryRedis());
    const bodies: string[] = [];
    let calls = 0;
    alertTest.setAlertOverride({
      url: 'https://alerts.example.test/hook',
      cooldownMs: 60_000,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        calls += 1;
        assert.equal(init?.signal instanceof AbortSignal, true);
        bodies.push(String(init?.body));
        if (calls === 1) throw new Error('temporary');
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
    });

    await postAlert('reachout_restricted', 'suppression active');
    assert.equal(calls, 2);
    const payload = JSON.parse(bodies[0] ?? '{}') as { text: string; kind: string; source: string };
    assert.equal(payload.kind, 'reachout_restricted');
    assert.equal(payload.source, 'new-reminder');
    assert.equal(payload.text.includes('628'), false);
    assert.equal(ALERT_FETCH_TIMEOUT_MS, 5_000);

    await postAlert('reachout_restricted', 'suppression active again');
    assert.equal(calls, 2);
  });

  it('reads alertWebhookUrl and cooldown from live operationalSettings and enforces SSRF guard on delivery', async () => {
    cooldownTest.setRedisOverride(createMemoryRedis());
    const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), redirect: init?.redirect });
        return new Response(null, { status: 204 });
      }),
    );

    const getSpy = vi.spyOn(operationalSettings, 'get').mockImplementation((async (key: string) => {
      if (key === 'botHealth.alertWebhookUrl') return 'http://169.254.169.254/latest/meta-data';
      if (key === 'botHealth.failureAlertCooldownMinutes') return 10;
      throw new Error(`unexpected key ${key}`);
    }) as never);

    try {
      await postAlert('logged_out', 'blocked by ssrf');
      assert.equal(calls.length, 0, 'SSRF-unsafe operator webhook must not be fetched');

      getSpy.mockImplementation((async (key: string) => {
        if (key === 'botHealth.alertWebhookUrl') return 'https://8.8.8.8/operator-hook';
        if (key === 'botHealth.failureAlertCooldownMinutes') return 10;
        throw new Error(`unexpected key ${key}`);
      }) as never);

      await postAlert('logged_out', 'session ended');
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.url, 'https://8.8.8.8/operator-hook');
      assert.equal(calls[0]?.redirect, 'manual');

      // Cooldown prevents immediate duplicate alert of same kind.
      await postAlert('logged_out', 'session ended again');
      assert.equal(calls.length, 1);
    } finally {
      getSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('scheduleReconnect exhaustion', () => {
  afterEach(() => {
    alertTest.setAlertOverride(null);
    clearReconnectState();
  });

  it('arms one cooldown timer and does not start another while it is waiting', () => {
    alertTest.setAlertOverride({
      url: '',
      cooldownMs: 60_000,
      fetchImpl: fetch,
    });
    waState.reconnectAttempts = MAX_RECONNECT_ATTEMPTS;
    scheduleReconnect();
    const timer = waState.reconnectTimer;
    assert.ok(timer);
    assert.equal(waState.reconnectCooldown, true);
    assert.equal(waState.reconnectAttempts, MAX_RECONNECT_ATTEMPTS);
    scheduleReconnect();
    assert.equal(waState.reconnectTimer, timer);
  });
});
