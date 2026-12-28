import { afterEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

import * as db from '../../src/db/database';
import * as waAuthRepo from '../../src/repositories/wa-auth.repository';
import { env } from '../../src/config/env';
import {
  adoptOriginalWhatsappBot,
  assertBotCanSend,
  BotNotReadyToSendError,
  extractPhoneFromAuthCreds,
  getWhatsappBotWithLiveStatus,
  listWhatsappBotsWithLiveStatus,
  normalizeBotName,
  normalizeBotPhone,
  readWhatsappBotQr,
  renameWhatsappBot,
  resolveDefaultSenderBotId,
  resolveJobSender,
  setPrimaryWhatsappBotSelection,
  setWhatsappBotEnabled,
  toWhatsappBotSummary,
  triggerWhatsappBotReconnect,
  updateWhatsappBot,
  verifyAuthenticatedBotPhone,
} from '../../src/services/whatsapp-bot.service';
import {
  waBotDisconnectResponse,
  waBotReconnectResponse,
  waQrResponse,
  waStatusResponse,
} from '../../src/web/health';
import { HttpError } from '../../src/web/http';
import { waState } from '../../src/modules/whatsapp/state';
import * as registry from '../../src/modules/whatsapp/registry';
import {
  dashboardWhatsappStatus,
  readBotQrFromWorker,
  readBotSnapshotsFromWorker,
  requestBotDisconnectOnWorker,
  requestBotReconnectOnWorker,
} from '../../src/web/wa-status-proxy';

describe('whatsapp-bot.service pure helpers & health bot endpoints (unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    waState.isReady = false;
  });

  test('extractPhoneFromAuthCreds & normalizeBotPhone handle valid and invalid inputs', () => {
    assert.equal(extractPhoneFromAuthCreds(null), null);
    assert.equal(extractPhoneFromAuthCreds('not-json'), null);
    assert.equal(extractPhoneFromAuthCreds(JSON.stringify({ me: {} })), null);
    assert.equal(extractPhoneFromAuthCreds(JSON.stringify({ me: { id: '123@s.whatsapp.net' } })), null);
    assert.equal(
      extractPhoneFromAuthCreds(JSON.stringify({ me: { id: '6281234567890:12@s.whatsapp.net' } })),
      '6281234567890',
    );
    assert.equal(normalizeBotPhone(''), null);
    assert.equal(normalizeBotPhone('1234'), null);
    assert.equal(normalizeBotPhone('081234567890'), '6281234567890');
  });

  test('normalizeBotName, assertBotCanSend, and resolveJobSender cover all branches', () => {
    assert.equal(normalizeBotName('  Bot Humas  '), 'Bot Humas');
    assert.throws(() => normalizeBotName('   '), HttpError);
    assert.throws(() => normalizeBotName('x'.repeat(81)), HttpError);

    assert.doesNotThrow(() =>
      assertBotCanSend({ id: 'b1', status: 'active', phone: '6281234567890' }),
    );
    assert.throws(
      () => assertBotCanSend({ id: 'b1', status: 'disabled', phone: '6281234567890' }),
      (e: unknown) => e instanceof BotNotReadyToSendError && e.code === 'bot_disabled',
    );
    assert.throws(
      () => assertBotCanSend({ id: 'b1', status: 'pending_pairing', phone: null }),
      (e: unknown) => e instanceof BotNotReadyToSendError && e.code === 'bot_pending_pairing',
    );

    assert.deepEqual(
      resolveJobSender({ payloadBotId: 'b1', persistedBotId: 'b2', hasPersistedRow: true }),
      { ok: false, error: 'sender_conflict' },
    );
    assert.deepEqual(
      resolveJobSender({ payloadBotId: null, persistedBotId: null, hasPersistedRow: true }),
      { ok: false, error: 'sender_unmatched' },
    );
    assert.deepEqual(
      resolveJobSender({ payloadBotId: null, persistedBotId: null, hasPersistedRow: false }),
      { ok: true, botId: null },
    );
    assert.deepEqual(
      resolveJobSender({ payloadBotId: null, persistedBotId: 'b1', hasPersistedRow: true }),
      { ok: true, botId: 'b1' },
    );
  });

  test('verifyAuthenticatedBotPhone and updateWhatsappBot enforce guards', async () => {
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    assert.deepEqual(await verifyAuthenticatedBotPhone('missing', '6281234567890'), {
      ok: false,
      error: 'bot_not_found',
    });

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce({
      id: 'b1',
      name: 'B1',
      sessionId: 's1',
      phone: '6281234567890',
      status: 'disabled',
      pairedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    assert.deepEqual(await verifyAuthenticatedBotPhone('b1', '6281234567890'), {
      ok: false,
      error: 'bot_disabled',
    });

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce({
      id: 'b1',
      name: 'B1',
      sessionId: 's1',
      phone: null,
      status: 'pending_pairing',
      pairedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    assert.deepEqual(await verifyAuthenticatedBotPhone('b1', 'bad'), {
      ok: false,
      error: 'invalid_authenticated_phone',
    });

    await assert.rejects(() => updateWhatsappBot('b1', {}, null), HttpError);
  });

  test('health worker endpoints handle botId status, QR, reconnect, and disconnect', async () => {
    const bot = {
      id: 'bot_health_1',
      name: 'Bot Health',
      sessionId: 'sess_health_1',
      phone: '6281234567890',
      status: 'active' as const,
      pairedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const byId = vi.spyOn(db, 'getWhatsappBotById');
    byId.mockResolvedValueOnce(null);
    await assert.rejects(
      () => waStatusResponse(new Request('http://localhost/wa/status?botId=missing')),
      (e: unknown) => e instanceof HttpError && e.status === 404,
    );

    byId.mockResolvedValueOnce(bot);
    const statusRes = await waStatusResponse(
      new Request(`http://localhost/wa/status?botId=${bot.id}`),
    );
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('cache-control'), 'no-store');

    byId.mockResolvedValueOnce(null);
    await assert.rejects(
      () => waQrResponse(new Request('http://localhost/wa/qr?botId=missing')),
      (e: unknown) => e instanceof HttpError && e.status === 404,
    );

    byId.mockResolvedValueOnce(bot);
    const qrRes = await waQrResponse(new Request(`http://localhost/wa/qr?botId=${bot.id}`));
    assert.equal(qrRes.status, 200);

    byId.mockResolvedValueOnce(null);
    await assert.rejects(
      () => waBotReconnectResponse('missing'),
      (e: unknown) => e instanceof HttpError && e.status === 404,
    );

    byId.mockResolvedValueOnce({ ...bot, status: 'disabled' });
    await assert.rejects(
      () => waBotReconnectResponse(bot.id),
      (e: unknown) => e instanceof HttpError && e.status === 409,
    );

    const connectSpy = vi.spyOn(registry, 'connectBotSession').mockResolvedValue();
    byId.mockResolvedValueOnce(bot);
    const reconnectRes = await waBotReconnectResponse(bot.id);
    assert.equal(reconnectRes.status, 200);
    assert.equal(connectSpy.mock.calls.length, 1);

    byId.mockResolvedValueOnce(null);
    await assert.rejects(
      () => waBotDisconnectResponse('missing'),
      (e: unknown) => e instanceof HttpError && e.status === 404,
    );

    const disconnectSpy = vi.spyOn(registry, 'disconnectBotSession').mockResolvedValue();
    byId.mockResolvedValueOnce(bot);
    const disconnectRes = await waBotDisconnectResponse(bot.id);
    assert.equal(disconnectRes.status, 200);
    assert.equal(disconnectSpy.mock.calls.length, 1);
  });

  test('whatsapp-bot.service error/guard branches & summary mapping', async () => {
    const activeBot = {
      id: 'bot_s1',
      name: 'Bot S1',
      sessionId: 'sess_s1',
      phone: '6281234567890',
      status: 'active' as const,
      pairedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const pendingBot = { ...activeBot, id: 'bot_p1', phone: null, status: 'pending_pairing' as const, pairedAt: null };
    const disabledBot = { ...activeBot, id: 'bot_d1', status: 'disabled' as const };

    // toWhatsappBotSummary connectionState branches
    assert.equal(toWhatsappBotSummary(disabledBot, null, { state: 'ready', isReady: true }, true).connectionState, 'disabled');
    assert.equal(toWhatsappBotSummary(activeBot, null, null, false).connectionState, 'connecting');
    assert.equal(toWhatsappBotSummary(activeBot, null, null, true).connectionState, 'unreachable');
    assert.equal(toWhatsappBotSummary(activeBot, null, { state: 'bogus_state', isReady: false }, true).connectionState, 'connecting');
    assert.equal(toWhatsappBotSummary(activeBot, activeBot.id, { state: 'ready', isReady: true }, true).isPrimary, true);

    // verifyAuthenticatedBotPhone duplicate & P2002 race
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(pendingBot);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValueOnce(activeBot);
    assert.deepEqual(await verifyAuthenticatedBotPhone(pendingBot.id, activeBot.phone), {
      ok: false,
      error: 'duplicate_phone',
    });

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(pendingBot);
    vi.spyOn(db, 'getWhatsappBotByPhone').mockResolvedValueOnce(null);
    vi.spyOn(db, 'markWhatsappBotPaired').mockRejectedValueOnce({ code: 'P2002' });
    assert.deepEqual(await verifyAuthenticatedBotPhone(pendingBot.id, '6281299999999'), {
      ok: false,
      error: 'duplicate_phone',
    });

    // readWhatsappBotQr: 404 & disabled bot returns empty QR
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => readWhatsappBotQr('missing'), (e: unknown) => e instanceof HttpError && e.status === 404);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(disabledBot);
    const disabledQr = await readWhatsappBotQr(disabledBot.id);
    assert.equal(disabledQr.qr, null);
    assert.equal(disabledQr.connected, false);

    // triggerWhatsappBotReconnect: 404, 409 disabled
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => triggerWhatsappBotReconnect('missing', null), (e: unknown) => e instanceof HttpError && e.status === 404);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(disabledBot);
    await assert.rejects(() => triggerWhatsappBotReconnect(disabledBot.id, null), (e: unknown) => e instanceof HttpError && e.status === 409);

    // renameWhatsappBot: 404 & no-op same name
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => renameWhatsappBot('missing', 'Baru', null), (e: unknown) => e instanceof HttpError && e.status === 404);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(activeBot);
    vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValueOnce(activeBot.id);
    const renamedNoop = await renameWhatsappBot(activeBot.id, activeBot.name, null);
    assert.equal(renamedNoop.name, activeBot.name);

    // setWhatsappBotEnabled: 404 & 409 pending_pairing & no-op enable
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => setWhatsappBotEnabled('missing', true, null), (e: unknown) => e instanceof HttpError && e.status === 404);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(pendingBot);
    await assert.rejects(() => setWhatsappBotEnabled(pendingBot.id, true, null), (e: unknown) => e instanceof HttpError && e.status === 409);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(activeBot);
    vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValueOnce(activeBot.id);
    const sameEnabled = await setWhatsappBotEnabled(activeBot.id, true, null);
    assert.equal(sameEnabled.enabled, true);

    // setPrimaryWhatsappBotSelection: 400 empty, 404 missing, 409 disabled, 409 pending_pairing
    await assert.rejects(() => setPrimaryWhatsappBotSelection('   ', null), (e: unknown) => e instanceof HttpError && e.status === 400);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    await assert.rejects(() => setPrimaryWhatsappBotSelection('missing', null), (e: unknown) => e instanceof HttpError && e.status === 404);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(disabledBot);
    await assert.rejects(() => setPrimaryWhatsappBotSelection(disabledBot.id, null), (e: unknown) => e instanceof HttpError && e.status === 409);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(pendingBot);
    await assert.rejects(() => setPrimaryWhatsappBotSelection(pendingBot.id, null), (e: unknown) => e instanceof HttpError && e.status === 409);

    // adoptOriginalWhatsappBot P2002 concurrent race & resolveDefaultSenderBotId fallback
    vi.spyOn(waAuthRepo, 'waAuthGet').mockResolvedValue(null);
    vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValueOnce(null).mockResolvedValueOnce(activeBot);
    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    vi.spyOn(db, 'createWhatsappBot').mockRejectedValueOnce({ code: 'P2002' });
    vi.spyOn(db, 'ensurePrimaryWhatsappBotConfig').mockResolvedValueOnce(activeBot.id);
    const adopted = await adoptOriginalWhatsappBot({ sessionId: 'sess_race' });
    assert.equal(adopted.created, false);
    assert.equal(adopted.bot.id, activeBot.id);

    vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValueOnce(null);
    vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValueOnce(activeBot);
    vi.spyOn(db, 'ensurePrimaryWhatsappBotConfig').mockResolvedValueOnce(activeBot.id);
    assert.equal(await resolveDefaultSenderBotId(), activeBot.id);

    // listWhatsappBotsWithLiveStatus & getWhatsappBotWithLiveStatus missing
    vi.spyOn(db, 'getWhatsappBotBySessionId').mockResolvedValue(activeBot);
    vi.spyOn(db, 'ensurePrimaryWhatsappBotConfig').mockResolvedValue(activeBot.id);
    vi.spyOn(db, 'listWhatsappBots').mockResolvedValueOnce([activeBot]);
    vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValueOnce(activeBot.id);
    const list = await listWhatsappBotsWithLiveStatus();
    assert.equal(list.bots.length, 1);

    vi.spyOn(db, 'getWhatsappBotById').mockResolvedValueOnce(null);
    vi.spyOn(db, 'getPrimaryWhatsappBotId').mockResolvedValueOnce(activeBot.id);
    assert.equal(await getWhatsappBotWithLiveStatus('missing'), null);
  });

  test('wa-status-proxy handles split-mode unreachable worker and mismatched QR botId safely', async () => {
    const prevRole = env.REMINDER_ROLE;
    const prevFetch = globalThis.fetch;
    try {
      (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
      assert.equal(dashboardWhatsappStatus(null), 'unreachable');
      assert.equal(dashboardWhatsappStatus({ state: 'ready', isReady: true }), 'connected');
      assert.equal(dashboardWhatsappStatus({ state: 'connecting', isReady: false }), 'disconnected');

      // Worker throws network error -> returns null / empty QR / false
      globalThis.fetch = (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch;
      assert.equal(await readBotSnapshotsFromWorker(), null);
      assert.equal(await readBotSnapshotsFromWorker('bot_1'), null);
      assert.equal((await readBotQrFromWorker('bot_1')).qr, null);
      assert.equal(await requestBotReconnectOnWorker('bot_1'), false);
      assert.equal(await requestBotDisconnectOnWorker('bot_1'), false);

      // Mismatched botId QR response is discarded (never leaks another bot's QR)
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ botId: 'bot_other', qr: 'leaked-qr', connected: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;
      assert.equal((await readBotQrFromWorker('bot_1')).qr, null);

      // Valid split-mode all-bots snapshot response
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            state: 'ready',
            isReady: true,
            bots: { bot_1: { state: 'ready', isReady: true }, bot_2: { state: 123, isReady: false } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;
      const snaps = await readBotSnapshotsFromWorker();
      assert.equal(snaps?.bot_1?.isReady, true);
      assert.equal(snaps?.bot_2?.state, 'connecting');
    } finally {
      globalThis.fetch = prevFetch;
      (env as { REMINDER_ROLE: string }).REMINDER_ROLE = prevRole;
    }
  });
});
