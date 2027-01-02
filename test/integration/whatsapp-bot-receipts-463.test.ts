import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

import { uniquePhone } from './support/real-deps';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis, getRedisConnection } from '../../src/infra/redis';
import * as db from '../../src/db/database';
import {
  blockReachOut,
  clearReachOut,
  isReachOutBlocked,
  listReachOutBlocks,
} from '../../src/infra/reachout-suppression';
import {
  setNotificationMsgId,
  takeNotificationMsgId,
  _test as msgIdMapTest,
} from '../../src/infra/notification-msgid-map';
import {
  closeNotificationQueue,
  getWebhookQueue,
  _test as notifQueueTest,
  type NotificationJobPayload,
} from '../../src/queues/notification-queue';
import { handleMessage } from '../../src/modules/handler';
import { wa, _test as waTest } from '../../src/modules/whatsapp';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';

const RUN = Date.now();
const BOT_B_ID = `bot_463_b_${RUN}`;

describe('#120 isolate WhatsApp receipts and outreach restrictions by bot (integration)', () => {
  const createdPhones: string[] = [];

  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Isolasi B',
        sessionId: `session_463_b_${RUN}`,
        phone: `62855${String(RUN).slice(-8)}`,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active' },
    });
  });

  afterEach(async () => {
    waTest.multiBot.disable();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await clearReachOut(phone, DEFAULT_BOT_ID);
      await clearReachOut(phone, BOT_B_ID);
      await clearReachOut(phone);
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
    await closeNotificationQueue();
    await closeRedis();
  });

  test('late 463 delivered twice with identical WA message IDs on A and B reconciles only A once, enqueues one callback, and keeps B eligible', async () => {
    const prisma = getPrisma();
    const phone = uniquePhone();
    createdPhones.push(phone);
    await db.upsertUser(phone, 'Pegawai 463', 'user');
    await db.promoteUserToVerified(phone);

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_463_b_${RUN}`, phone: `62855${String(RUN).slice(-8)}`, isReady: true });

    const sharedWaMsgId = `WAMID-IDENTICAL-${RUN}`;
    waTest.multiBot.queueOutboundMessageId(DEFAULT_BOT_ID, sharedWaMsgId);
    waTest.multiBot.queueOutboundMessageId(BOT_B_ID, sharedWaMsgId);

    const notifA = await db.createNotificationQueued({
      phone,
      message: 'Notif dari Bot A',
      callbackUrl: 'https://hooks.example.com/a',
      botId: DEFAULT_BOT_ID,
    });
    const notifB = await db.createNotificationQueued({
      phone,
      message: 'Notif dari Bot B',
      callbackUrl: 'https://hooks.example.com/b',
      botId: BOT_B_ID,
    });

    await notifQueueTest.processNotificationJob({
      id: `job-a-${RUN}`,
      data: {
        notificationId: notifA.id,
        phone,
        message: 'Notif dari Bot A',
        expiresAtMs: Date.now() + 300_000,
        callbackUrl: 'https://hooks.example.com/a',
        botId: DEFAULT_BOT_ID,
      },
    } as unknown as Job<NotificationJobPayload>);

    await notifQueueTest.processNotificationJob({
      id: `job-b-${RUN}`,
      data: {
        notificationId: notifB.id,
        phone,
        message: 'Notif dari Bot B',
        expiresAtMs: Date.now() + 300_000,
        callbackUrl: 'https://hooks.example.com/b',
        botId: BOT_B_ID,
      },
    } as unknown as Job<NotificationJobPayload>);

    // Give fire-and-forget Redis msgId writes a moment to settle.
    await new Promise((r) => setTimeout(r, 100));

    // Deliver late 463 for Bot A TWICE.
    const first463 = await waTest.multiBot.emitAck463(DEFAULT_BOT_ID, {
      remoteJid: `${phone}@s.whatsapp.net`,
      msgId: sharedWaMsgId,
    });
    const second463 = await waTest.multiBot.emitAck463(DEFAULT_BOT_ID, {
      remoteJid: `${phone}@s.whatsapp.net`,
      msgId: sharedWaMsgId,
    });

    assert.equal(first463.reconciledNotificationId, notifA.id);
    assert.equal(first463.webhookEnqueued, true);
    assert.equal(second463.reconciledNotificationId, null, 'second 463 must not reconcile again');
    assert.equal(second463.webhookEnqueued, false, 'second 463 must not enqueue a second callback');

    const rowA = await prisma.notification.findUnique({ where: { id: notifA.id } });
    const rowB = await prisma.notification.findUnique({ where: { id: notifB.id } });
    assert.equal(rowA?.status, 'FAILED');
    assert.equal(rowA?.lastError, 'wa_ack_463_reachout');
    assert.equal(rowB?.status, 'SENT', 'Bot B notification with identical WA msgId must remain SENT');

    // Exactly one FAILED webhook job exists for A, none for B.
    const whQueue = getWebhookQueue();
    const failWhA = await whQueue.getJob(`webhook|${notifA.id}|FAILED`);
    const failWhB = await whQueue.getJob(`webhook|${notifB.id}|FAILED`);
    assert.ok(failWhA);
    assert.equal(failWhB, undefined);
    await failWhA.remove();

    // Restriction applies ONLY to Bot A; Bot B remains eligible to send to the same employee!
    assert.equal(await isReachOutBlocked(phone, DEFAULT_BOT_ID), true);
    assert.equal(await isReachOutBlocked(phone, BOT_B_ID), false);

    const followupB = await db.createNotificationQueued({
      phone,
      message: 'Bot B masih boleh kirim',
      botId: BOT_B_ID,
    });
    await notifQueueTest.processNotificationJob({
      id: `job-b2-${RUN}`,
      data: {
        notificationId: followupB.id,
        phone,
        message: 'Bot B masih boleh kirim',
        expiresAtMs: Date.now() + 300_000,
        botId: BOT_B_ID,
      },
    } as unknown as Job<NotificationJobPayload>);
    assert.equal((await prisma.notification.findUnique({ where: { id: followupB.id } }))?.status, 'SENT');

    // Inbound activity on B with identical inbound ID CANNOT unblock A and CANNOT hide A's inbound event!
    const receivedBots: string[] = [];
    const off = wa.onMessage(async (msg) => {
      receivedBots.push(msg.botId ?? 'unknown');
      await handleMessage(msg);
    });
    try {
      const sameInboundId = `IN-IDENTICAL-${RUN}`;
      const processedB = await waTest.multiBot.emitIncoming(BOT_B_ID, {
        id: sameInboundId,
        from: phone,
        body: 'halo bot B',
      });
      assert.equal(processedB, true);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(await isReachOutBlocked(phone, DEFAULT_BOT_ID), true, 'reply on B must NOT unblock A');

      // Duplicate on B is skipped.
      const dupB = await waTest.multiBot.emitIncoming(BOT_B_ID, {
        id: sameInboundId,
        from: phone,
        body: 'halo bot B',
      });
      assert.equal(dupB, false);

      // Same inbound message ID on A is NOT hidden by B and DOES unblock A!
      const processedA = await waTest.multiBot.emitIncoming(DEFAULT_BOT_ID, {
        id: sameInboundId,
        from: phone,
        body: 'halo bot A',
      });
      assert.equal(processedA, true);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(await isReachOutBlocked(phone, DEFAULT_BOT_ID), false, 'qualifying reply on A must unblock A');
      assert.deepEqual(receivedBots, [BOT_B_ID, DEFAULT_BOT_ID]);
    } finally {
      off();
    }
  });

  test('restriction expires by TTL and legacy unscoped mappings/restrictions apply only to original bot with remaining TTL', async () => {
    const phone = uniquePhone();
    createdPhones.push(phone);

    // 1. Expiry clearing path.
    await blockReachOut(phone, 150, BOT_B_ID);
    assert.equal(await isReachOutBlocked(phone, BOT_B_ID), true);
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(await isReachOutBlocked(phone, BOT_B_ID), false);

    // 2. Legacy unscoped 463 restriction applies to DEFAULT_BOT_ID only and retains remaining TTL.
    await blockReachOut(phone, 45_000); // unscoped legacy key
    assert.equal(await isReachOutBlocked(phone, DEFAULT_BOT_ID), true);
    assert.equal(await isReachOutBlocked(phone, BOT_B_ID), false);
    const listed = await listReachOutBlocks(DEFAULT_BOT_ID);
    const entry = listed.find((b) => b.phone === phone);
    assert.ok(entry && entry.ttlMs > 10_000 && entry.ttlMs <= 45_000);

    // 3. Legacy unscoped outbound msgId mapping is consumable ONLY by DEFAULT_BOT_ID (retaining TTL), never by Bot B.
    const legacyMsgId = `LEGACY-MSG-${RUN}`;
    await setNotificationMsgId(legacyMsgId, 'legacy-notif-1', 60_000);
    const ttlBefore = await getRedisConnection().pttl(msgIdMapTest.legacyMsgIdKey(legacyMsgId));
    assert.ok(ttlBefore > 10_000);
    assert.equal(await takeNotificationMsgId(legacyMsgId, BOT_B_ID), null, 'Bot B must not consume legacy mapping');
    assert.equal(await takeNotificationMsgId(legacyMsgId, DEFAULT_BOT_ID), 'legacy-notif-1');
    assert.equal(await takeNotificationMsgId(legacyMsgId, DEFAULT_BOT_ID), null);
  });
});
