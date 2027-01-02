import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

const HEALTH_TOKEN = vi.hoisted(() => (process.env.HEALTH_TOKEN = 'multi-bot-pairing-health-token-0123'));

import { createHealthHandler } from '../../apps/server/src/health-handler';
import { env } from '../../src/config/env';
import { getPrisma } from '../../src/infra/prisma';
import * as waAuthRepo from '../../src/repositories/wa-auth.repository';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { wa, _test as waTest } from '../../src/modules/whatsapp';
import { createInject, type Inject } from '../support/http-client';
import {
  assertApiError,
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';

const RUN = Date.now();
const PHONE_A = '6280000000001';
const PHONE_B = `62877${String(RUN).slice(-8)}`;
const PHONE_WRONG = `62866${String(RUN).slice(-8)}`;

describe('#119 pair and reconnect independent bots in one worker (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  let workerHealth: Inject;
  let schedulerHealth: Inject;
  const createdBotIds: string[] = [];
  const previousRole = env.REMINDER_ROLE;

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    workerHealth = createInject(createHealthHandler({ ownsWhatsapp: true }));
    schedulerHealth = createInject(createHealthHandler({ ownsWhatsapp: false }));
  });

  afterEach(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    waTest.multiBot.disable();
  });

  afterAll(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = previousRole;
    const prisma = getPrisma();
    if (createdBotIds.length > 0) {
      await prisma.whatsappBot.deleteMany({ where: { id: { in: createdBotIds } } });
    }
    await prisma.whatsappAuthState.deleteMany({ where: { sessionId: 'default' } });
    await who?.remove();
    await app.close();
  });

  test('pair A and B independently, reject duplicate and mismatched numbers without overwriting credentials, reconnect A, and isolate owner loss', async () => {
    const prisma = getPrisma();
    waTest.multiBot.enable();

    const credsA = JSON.stringify({ registered: true, me: { id: `${PHONE_A}:1@s.whatsapp.net` } });
    await waAuthRepo.waAuthSet('default', 'creds', credsA);

    waTest.multiBot.registerBot({
      botId: DEFAULT_BOT_ID,
      sessionId: 'default',
      phone: PHONE_A,
      isReady: true,
    });

    // 1. Add Bot B via adminWrite Start route (uncached, audited, starts pending_pairing).
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/wa/bots',
      ...who.admin.write,
      payload: { name: 'Bot Survei B' },
    });
    assert.equal(createRes.statusCode, 201, createRes.body);
    assert.equal(createRes.headers['cache-control'], 'no-store');
    const botB = createRes.json().bot as {
      id: string;
      name: string;
      phone: string | null;
      adminState: string;
      isPrimary: boolean;
    };
    createdBotIds.push(botB.id);
    assert.equal(botB.name, 'Bot Survei B');
    assert.equal(botB.phone, null);
    assert.equal(botB.adminState, 'pending_pairing');
    assert.equal(botB.isPrimary, false);

    // Register Bot B in the two-bot test double with its own QR.
    const botBRow = await prisma.whatsappBot.findUniqueOrThrow({ where: { id: botB.id } });
    waTest.multiBot.registerBot({
      botId: botB.id,
      sessionId: botBRow.sessionId,
      qr: 'qr-only-for-bot-b',
      isReady: false,
    });

    // Combined mode: Start reads the exact domain session QR for B (never A's) and A is connected.
    const qrBRes = await app.inject({
      method: 'GET',
      url: `/api/v1/wa/bots/${botB.id}/qr`,
      cookies: who.admin.cookies,
    });
    assert.equal(qrBRes.statusCode, 200, qrBRes.body);
    assert.equal(qrBRes.headers['cache-control'], 'no-store');
    assert.equal(qrBRes.json().botId, botB.id);
    assert.equal(qrBRes.json().qr, 'qr-only-for-bot-b');

    const qrARes = await app.inject({
      method: 'GET',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}/qr`,
      cookies: who.admin.cookies,
    });
    assert.equal(qrARes.statusCode, 200);
    assert.equal(qrARes.json().connected, true);
    assert.equal(qrARes.json().qr, null);

    // Neither API keys nor unauthenticated clients can read per-bot QR data.
    assertApiError(
      await app.inject({ method: 'GET', url: `/api/v1/wa/bots/${botB.id}/qr`, headers: who.key.all }),
      403,
      'forbidden',
    );
    assertApiError(
      await app.inject({ method: 'GET', url: `/api/v1/wa/bots/${botB.id}/qr` }),
      401,
      'unauthorized',
    );

    // 2. Duplicate number rejection: Bot B attempting to pair with A's number is rejected without overwriting A.
    const dupAttempt = await waTest.multiBot.simulateOpen(botB.id, PHONE_A);
    assert.deepEqual(dupAttempt, { ok: false, error: 'duplicate_phone' });
    assert.equal((await prisma.whatsappBot.findUnique({ where: { id: botB.id } }))?.phone, null);
    assert.equal((await prisma.whatsappBot.findUnique({ where: { id: botB.id } }))?.status, 'pending_pairing');
    assert.equal(waTest.multiBot.getBot(DEFAULT_BOT_ID)?.isReady, true);

    // 3. Valid pairing for Bot B succeeds and transitions B to active.
    const pairB = await waTest.multiBot.simulateOpen(botB.id, PHONE_B);
    assert.deepEqual(pairB, { ok: true, phone: PHONE_B });
    assert.equal((await prisma.whatsappBot.findUnique({ where: { id: botB.id } }))?.phone, PHONE_B);
    assert.equal((await prisma.whatsappBot.findUnique({ where: { id: botB.id } }))?.status, 'active');

    // 4. Mismatched number rejection on A reconnect: does NOT overwrite A's phone or trusted credentials.
    const mismatchAttempt = await waTest.multiBot.simulateOpen(DEFAULT_BOT_ID, PHONE_WRONG);
    assert.deepEqual(mismatchAttempt, { ok: false, error: 'phone_mismatch' });
    assert.equal((await prisma.whatsappBot.findUnique({ where: { id: DEFAULT_BOT_ID } }))?.phone, PHONE_A);
    assert.equal(await waAuthRepo.waAuthGet('default', 'creds'), credsA);

    // 5. Reconnecting A with the same number succeeds and preserves identity/history.
    const reconnectA = await waTest.multiBot.simulateOpen(DEFAULT_BOT_ID, PHONE_A);
    assert.deepEqual(reconnectA, { ok: true, phone: PHONE_A });
    assert.equal(waTest.multiBot.getBot(DEFAULT_BOT_ID)?.isReady, true);

    // 6. Owner loss on A closes ONLY A; B remains connected and continues sending/receiving.
    const receivedByBot: Array<{ botId?: string; body: string }> = [];
    const off = wa.onMessage((msg) => {
      receivedByBot.push({ botId: msg.botId, body: msg.body });
    });
    try {
      waTest.multiBot.simulateOwnerLost(DEFAULT_BOT_ID);
      assert.equal(waTest.multiBot.getBot(DEFAULT_BOT_ID)?.isReady, false);
      assert.equal(waTest.multiBot.getBot(DEFAULT_BOT_ID)?.lastIncident, 'owner_lost');
      assert.equal(waTest.multiBot.getBot(botB.id)?.isReady, true);

      // Sending through A returns null while B sends and receives normally.
      assert.equal(await wa.sendMessage('6281234560001', 'via A', { botId: DEFAULT_BOT_ID }), null);
      const sentB = await wa.sendMessage('6281234560001', 'via B', { botId: botB.id });
      assert.ok(sentB);
      assert.equal(waTest.multiBot.getSent(botB.id).length, 1);
      assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 0);

      await waTest.multiBot.emitIncoming(botB.id, { from: '6281234560001', body: 'halo bot b' });
      assert.equal(receivedByBot.length, 1);
      assert.equal(receivedByBot[0]?.botId, botB.id);
    } finally {
      off();
    }

    // 7. Reconnect endpoint in combined mode restarts A without touching B and audits the action.
    const reconnectRes = await app.inject({
      method: 'POST',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}/reconnect`,
      ...who.admin.write,
    });
    assert.equal(reconnectRes.statusCode, 200, reconnectRes.body);
    assert.deepEqual(reconnectRes.json(), { ok: true, botId: DEFAULT_BOT_ID });
    assert.equal(waTest.multiBot.getBot(botB.id)?.isReady, true);
  });

  test('split-mode proxy carries selected botId behind HEALTH_TOKEN, handles worker outage without leaking credentials, and scheduler never serves QR', async () => {
    const prisma = getPrisma();
    waTest.multiBot.enable();

    const botB = await prisma.whatsappBot.create({
      data: {
        name: 'Bot Split B',
        sessionId: `split_b_${RUN}`,
        phone: null,
        status: 'pending_pairing',
      },
    });
    createdBotIds.push(botB.id);

    waTest.multiBot.registerBot({
      botId: DEFAULT_BOT_ID,
      sessionId: 'default',
      phone: PHONE_A,
      isReady: false,
      qr: 'secret-qr-A',
    });
    waTest.multiBot.registerBot({
      botId: botB.id,
      sessionId: botB.sessionId,
      isReady: false,
      qr: 'secret-qr-B',
    });

    const healthHeaders = { authorization: `Bearer ${HEALTH_TOKEN}` };

    // Worker serves per-bot QR and reconnect behind HEALTH_TOKEN; scheduler returns 404.
    const workerQrB = await workerHealth({ url: `/wa/qr?botId=${botB.id}`, headers: healthHeaders });
    assert.equal(workerQrB.statusCode, 200, workerQrB.body);
    assert.equal(workerQrB.json().botId, botB.id);
    assert.equal(workerQrB.json().qr, 'secret-qr-B');

    const schedQrB = await schedulerHealth({ url: `/wa/qr?botId=${botB.id}`, headers: healthHeaders });
    assert.equal(schedQrB.statusCode, 404);
    const schedReconnect = await schedulerHealth({
      method: 'POST',
      url: `/wa/bots/${botB.id}/reconnect`,
      headers: healthHeaders,
    });
    assert.equal(schedReconnect.statusCode, 404);

    // Web role must never open sockets directly.
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
    await assert.rejects(() => wa.connectBotSession(botB.id), /cannot open WhatsApp sessions/);

    // Split mode proxy: forwards selected botId to worker and rejects mismatched upstream botId.
    const originalFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes(`/wa/qr?botId=${botB.id}`)) {
        return new Response(
          JSON.stringify({
            botId: botB.id,
            connected: false,
            qr: 'proxied-qr-B',
            dataUrl: 'data:image/png;base64,BBBB',
            generatedAt: '2026-12-27T12:00:00.000Z',
            pairing: { enabled: false, phone: null, code: null, generatedAt: null },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes(`/wa/bots/${botB.id}/reconnect`) && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, botId: botB.id }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('unavailable', { status: 503 });
    }) as typeof fetch;

    try {
      const splitQr = await app.inject({
        method: 'GET',
        url: `/api/v1/wa/bots/${botB.id}/qr`,
        cookies: who.admin.cookies,
      });
      assert.equal(splitQr.statusCode, 200, splitQr.body);
      assert.equal(splitQr.json().botId, botB.id);
      assert.equal(splitQr.json().qr, 'proxied-qr-B');
      assert.ok(seenUrls.some((u) => u.includes(`/wa/qr?botId=${botB.id}`)));

      const splitReconnect = await app.inject({
        method: 'POST',
        url: `/api/v1/wa/bots/${botB.id}/reconnect`,
        ...who.admin.write,
      });
      assert.equal(splitReconnect.statusCode, 200, splitReconnect.body);

      // Worker unavailable for A: returns empty disconnected payload and NEVER returns B's QR.
      const unavailableQr = await app.inject({
        method: 'GET',
        url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}/qr`,
        cookies: who.admin.cookies,
      });
      assert.equal(unavailableQr.statusCode, 200);
      assert.equal(unavailableQr.json().botId, DEFAULT_BOT_ID);
      assert.equal(unavailableQr.json().qr, null);
      assert.equal(unavailableQr.json().connected, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
