import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

vi.hoisted(() => {
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
  process.env.OUTBOUND_JITTER_MS = '0';
});

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));

import {
  assertApiError,
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';
import { uniquePhone } from './support/real-deps';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';
import {
  closeNotificationQueue,
  getNotificationQueue,
  _test as notifQueueTest,
  type NotificationJobPayload,
  type NotificationWebhookJobPayload,
} from '../../src/queues/notification-queue';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_apikey_b_${RUN}`;
const BOT_B_PHONE = `62881${String(RUN).slice(-8)}`;

describe('#126 API key assigned WhatsApp sender and disabled-bot intake (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdKeyIds: string[] = [];
  const createdPhones: string[] = [];
  const queuedJobIds: string[] = [];

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Aplikasi B',
        sessionId: `session_apikey_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });
  });

  afterEach(async () => {
    waTest.multiBot.disable();
    const prisma = getPrisma();
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'active' } }).catch(() => {});
    for (const id of queuedJobIds.splice(0)) {
      const job = await getNotificationQueue().getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    await closeNotificationQueue();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await clearReachOut(phone, DEFAULT_BOT_ID);
      await clearReachOut(phone, BOT_B_ID);
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    if (createdKeyIds.length > 0) {
      await prisma.apiKey.deleteMany({ where: { id: { in: createdKeyIds } } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
    await who?.remove();
    await app.close();
  });

  test('round-trips API key bot assignment, binds notifications with replay/reassignment/409 bot_disabled semantics, enforces key isolation, and signs callback over exact body', async () => {
    const prisma = getPrisma();
    const empAOnly = uniquePhone();
    const empBlockedB = uniquePhone();
    createdPhones.push(empAOnly, empBlockedB);

    await prisma.user.createMany({
      data: [
        { phone: empAOnly, name: 'Emp Cold On B', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: empBlockedB, name: 'Emp Blocked On B', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await db.promoteUserToVerified(empAOnly, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(empBlockedB, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(empBlockedB, BOT_B_ID);
    await blockReachOut(empBlockedB, 60_000, BOT_B_ID);

    // 1. Legacy create without botId binds current primary once; explicit botId binds Bot B.
    const legacyKeyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      ...who.admin.write,
      payload: { name: `Legacy App ${RUN}`, scopes: ['read', 'write'], appCode: `leg_${String(RUN).slice(-5)}` },
    });
    assert.equal(legacyKeyRes.statusCode, 200, legacyKeyRes.body);
    const legacyKey = legacyKeyRes.json();
    createdKeyIds.push(legacyKey.id);
    assert.equal(legacyKey.botId, DEFAULT_BOT_ID);

    const appBKeyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      ...who.admin.write,
      payload: {
        name: `App B ${RUN}`,
        scopes: ['read', 'write'],
        appCode: `appb_${String(RUN).slice(-5)}`,
        appLabel: 'APPB',
        defaultCallbackUrl: 'https://appb.example.com/webhooks/wa',
        botId: BOT_B_ID,
      },
    });
    assert.equal(appBKeyRes.statusCode, 200, appBKeyRes.body);
    const appBKey = appBKeyRes.json();
    createdKeyIds.push(appBKey.id);
    assert.equal(appBKey.botId, BOT_B_ID);
    assert.equal(appBKey.botName, 'Bot Aplikasi B');
    assert.ok(appBKey.webhookSecret);

    // Partial edit without botId preserves BOT_B_ID; list exposes botId/botName and NO secrets!
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/api-keys/${appBKey.id}`,
      ...who.admin.write,
      payload: { name: `App B Renamed ${RUN}` },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().key.botId, BOT_B_ID);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/api-keys',
      cookies: who.admin.cookies,
    });
    assert.equal(listRes.statusCode, 200);
    const listedB = listRes.json().keys.find((k: { id: string }) => k.id === appBKey.id);
    assert.equal(listedB.botId, BOT_B_ID);
    assert.equal(listedB.botName, 'Bot Aplikasi B');
    assert.equal(listedB.webhookSecret, undefined);
    assert.equal(listedB.key, undefined);
    assert.ok(!listRes.body.includes(appBKey.webhookSecret));

    // 2. Temporarily disconnected active Bot B is ACCEPTED at intake; body botId override is ignored!
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_apikey_b_${RUN}`, phone: BOT_B_PHONE, isReady: false });

    const idem1 = `appb:evt:${RUN}:1`;
    const send1 = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': appBKey.key },
      payload: {
        phone: empAOnly,
        message: 'Pesan penting App B',
        priority: 'urgent',
        idempotencyKey: idem1,
        botId: DEFAULT_BOT_ID, // attempted override -> must be ignored!
      },
    });
    assert.equal(send1.statusCode, 200, send1.body);
    const notif1Id = send1.json().notification.id as string;
    const notif1Row = await prisma.notification.findUnique({ where: { id: notif1Id } });
    assert.equal(notif1Row?.botId, BOT_B_ID, 'sender must come from API key, never payload override');

    // Key isolation: legacyKey cannot read appBKey's notification!
    assertApiError(
      await app.inject({
        method: 'GET',
        url: `/api/v1/notifications/${notif1Id}`,
        headers: { 'x-api-key': legacyKey.key },
      }),
      404,
      'not_found',
    );

    // SSRF guard rejects loopback callback at intake.
    assertApiError(
      await app.inject({
        method: 'POST',
        url: '/api/v1/notifications',
        headers: { 'x-api-key': appBKey.key },
        payload: {
          phone: empAOnly,
          message: 'Bad callback',
          callbackUrl: 'http://127.0.0.1:8080/hook',
        },
      }),
      400,
      'unsafe_callback_url',
    );

    // Process notif1 after Bot B reconnects -> cold-contact prompt includes Bot B's wa.me link + signed webhook callback!
    waTest.multiBot.setReady(BOT_B_ID, true);
    const notifJob1 = (await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized'])).find(
      (j) => j.data.notificationId === notif1Id,
    );
    assert.ok(notifJob1);
    if (notifJob1.id) queuedJobIds.push(notifJob1.id);
    assert.equal(notifJob1.data.trusted, false, 'cold on Bot B must use cold pacing');

    await notifQueueTest.processNotificationJob(notifJob1 as unknown as Job<NotificationJobPayload>);
    await notifJob1.remove();
    const sent1 = waTest.multiBot.getSent(BOT_B_ID)[0];
    assert.ok(sent1 && typeof sent1.content === 'string' && sent1.content.includes(`https://wa.me/${BOT_B_PHONE}`));

    // Verify signed callback over exact raw JSON body.
    const capturedWebhooks: Array<{ body: string; signature: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      capturedWebhooks.push({ body: String(init?.body ?? ''), signature: headers['X-Signature']! });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      await notifQueueTest.processNotificationWebhookJob({
        id: `wh-appb-${RUN}`,
        attemptsMade: 0,
        data: {
          notificationId: notif1Id,
          phone: empAOnly,
          status: 'SENT',
          callbackUrl: 'https://appb.example.com/webhooks/wa',
          sentAtIso: new Date().toISOString(),
        } satisfies NotificationWebhookJobPayload,
      } as unknown as Job<NotificationWebhookJobPayload>);
    } finally {
      globalThis.fetch = origFetch;
    }
    assert.equal(capturedWebhooks.length, 1);
    const expectedSig = `sha256=${createHmac('sha256', appBKey.webhookSecret).update(capturedWebhooks[0]!.body).digest('hex')}`;
    assert.equal(capturedWebhooks[0]!.signature, expectedSig);

    // 3. Disable Bot B:
    //    - Valid single replay (idem1) STILL returns existing result (200/202 deduplicated: true)!
    //    - New single request returns HTTP 409 { error: 'bot_disabled' } with ZERO row persisted!
    //    - Mixed batch returns deduplicated ok for idem1 and per-item bot_disabled for new item in exact order!
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'disabled' } });

    const replayDisabled = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': appBKey.key },
      payload: { phone: empAOnly, message: 'Pesan penting App B', idempotencyKey: idem1 },
    });
    assert.equal(replayDisabled.statusCode, 200, replayDisabled.body);
    assert.equal(replayDisabled.json().deduplicated, true);
    assert.equal(replayDisabled.json().notification.id, notif1Id);

    const beforeCount = await prisma.notification.count({ where: { createdByApiKeyId: appBKey.id } });
    const newWhileDisabled = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': appBKey.key },
      payload: { phone: empAOnly, message: 'Should fail 409', idempotencyKey: `appb:disabled:${RUN}` },
    });
    assertApiError(newWhileDisabled, 409, 'bot_disabled');
    assert.equal(await prisma.notification.count({ where: { createdByApiKeyId: appBKey.id } }), beforeCount, 'zero DB row on 409 bot_disabled');

    const mixedBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/batch',
      headers: { 'x-api-key': appBKey.key },
      payload: {
        items: [
          { phone: empAOnly, message: 'Replay in batch', idempotencyKey: idem1 },
          { phone: empAOnly, message: 'New while disabled', idempotencyKey: `appb:batch_dis:${RUN}` },
        ],
      },
    });
    assert.equal(mixedBatch.statusCode, 200, mixedBatch.body);
    const batchBody = mixedBatch.json();
    assert.deepEqual(batchBody.summary, { total: 2, queued: 0, deduplicated: 1, failed: 1 });
    assert.equal(batchBody.results[0].index, 0);
    assert.equal(batchBody.results[0].ok, true);
    assert.equal(batchBody.results[0].deduplicated, true);
    assert.equal(batchBody.results[0].notification.id, notif1Id);
    assert.equal(batchBody.results[1].index, 1);
    assert.equal(batchBody.results[1].ok, false);
    assert.equal(batchBody.results[1].error, 'bot_disabled');
    assert.equal(batchBody.results[1].idempotencyKey, `appb:batch_dis:${RUN}`);
    assert.equal(await prisma.notification.count({ where: { createdByApiKeyId: appBKey.id } }), beforeCount, 'zero DB row for disabled batch item');

    // 4. Reassign appBKey from disabled Bot B -> active Bot A:
    //    - Replay of idem1 STILL returns original notif1 (on Bot B).
    //    - New notification routes to Bot A!
    const reassignRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/api-keys/${appBKey.id}`,
      ...who.admin.write,
      payload: { botId: DEFAULT_BOT_ID },
    });
    assert.equal(reassignRes.statusCode, 200);
    assert.equal(reassignRes.json().key.botId, DEFAULT_BOT_ID);

    const replayReassigned = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': appBKey.key },
      payload: { phone: empAOnly, message: 'Replay after reassign', idempotencyKey: idem1 },
    });
    assert.equal(replayReassigned.statusCode, 200);
    assert.equal(replayReassigned.json().notification.id, notif1Id);

    const newAfterReassign = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': appBKey.key },
      payload: { phone: empAOnly, message: 'After reassign to A', priority: 'urgent', idempotencyKey: `appb:reassigned:${RUN}` },
    });
    assert.equal(newAfterReassign.statusCode, 200, newAfterReassign.body);
    const notif2Id = newAfterReassign.json().notification.id as string;
    const notif2Row = await prisma.notification.findUnique({ where: { id: notif2Id } });
    assert.equal(notif2Row?.botId, DEFAULT_BOT_ID);
    const notifJob2 = (await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized'])).find(
      (j) => j.data.notificationId === notif2Id,
    );
    if (notifJob2?.id) queuedJobIds.push(notifJob2.id);
    if (notifJob2) await notifJob2.remove();
  });
});
