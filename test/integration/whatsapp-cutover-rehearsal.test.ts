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

import {
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';
import { uniquePhone } from './support/real-deps';
import { env } from '../../src/config/env';
import { configure, getCurrentDate } from '../../src/config/time';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import { blockReachOut, clearReachOut, isReachOutBlocked } from '../../src/infra/reachout-suppression';
import {
  setNotificationMsgId,
  takeNotificationMsgId,
} from '../../src/infra/notification-msgid-map';
import {
  closeReminderQueue,
  getReminderQueue,
  _test as reminderQueueTest,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import {
  closeNotificationQueue,
  getNotificationQueue,
  _test as notifQueueTest,
  type NotificationJobPayload,
} from '../../src/queues/notification-queue';
import { dispatchInitial } from '../../src/modules/reminder-delivery';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import {
  adoptOriginalWhatsappBot,
  backfillSenderBindings,
  DEFAULT_BOT_ID,
} from '../../src/services/whatsapp-bot.service';
import { createHealthHandler } from '../../apps/server/src/health-handler';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_cutover_b_${RUN}`;
const BOT_B_PHONE = `62895${String(RUN).slice(-8)}`;
const LEGACY_REM_ID = `cutover_legacy_rem_${RUN}`;
const MULTI_REM_B_ID = `cutover_rem_b_${RUN}`;

describe('#129 single-account upgrade rehearsal, multi-bot cutover, and combined/split deployment checks', () => {
  let app: WebApp;
  let who: Credentials;
  const createdPhones: string[] = [];
  const createdKeyIds: string[] = [];
  const createdReminderIds = [LEGACY_REM_ID, MULTI_REM_B_ID];
  const queuedReminderJobs: string[] = [];
  const queuedNotifJobs: string[] = [];
  const previousRole = env.REMINDER_ROLE;
  const previousHealthToken = env.HEALTH_TOKEN;
  const previousWorkerUrl = env.WORKER_HEALTH_URL;

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
  });

  afterEach(async () => {
    configure({});
    waTest.multiBot.disable();
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    (env as { HEALTH_TOKEN: string }).HEALTH_TOKEN = previousHealthToken;
    (env as { WORKER_HEALTH_URL: string }).WORKER_HEALTH_URL = previousWorkerUrl;
    for (const id of queuedReminderJobs.splice(0)) {
      const job = await getReminderQueue().getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    for (const id of queuedNotifJobs.splice(0)) {
      const job = await getNotificationQueue().getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    await closeReminderQueue();
    await closeNotificationQueue();
  });

  afterAll(async () => {
    configure({});
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = previousRole;
    (env as { HEALTH_TOKEN: string }).HEALTH_TOKEN = previousHealthToken;
    (env as { WORKER_HEALTH_URL: string }).WORKER_HEALTH_URL = previousWorkerUrl;
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await clearReachOut(phone);
      await clearReachOut(phone, DEFAULT_BOT_ID);
      await clearReachOut(phone, BOT_B_ID);
      await prisma.pendingReminderContext.deleteMany({ where: { phone } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.reminderDefinition.deleteMany({ where: { id: { in: createdReminderIds } } });
    if (createdKeyIds.length > 0) {
      await prisma.apiKey.deleteMany({ where: { id: { in: createdKeyIds } } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
    await who?.remove();
    await app.close();
  });

  test('populated single-account upgrade runs twice idempotently, reconciles legacy jobs/463/replies/receipts, stops on unmatched/conflict, and operates two independent senders across restart', async () => {
    const prisma = getPrisma();
    const emp1 = uniquePhone();
    const empBlockedLegacy = uniquePhone();
    createdPhones.push(emp1, empBlockedLegacy);

    // 1. Seed a populated single-account dataset with NULL bot_id rows + legacy unscoped Redis state.
    await prisma.user.createMany({
      data: [
        { phone: emp1, name: 'Pegawai Cutover 1', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: empBlockedLegacy, name: 'Pegawai Cutover 463', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await prisma.reminderDefinition.create({
      data: {
        id: LEGACY_REM_ID,
        scope: 'organization',
        title: 'Legacy Absen',
        time: '08:00',
        days: [1, 2, 3, 4, 5],
        messageTemplate: 'Halo {name}',
        target: 'custom',
        maxFollowups: 1,
        isActive: true,
        botId: null,
      },
    });
    const legacyDelivery = await prisma.reminderDelivery.create({
      data: {
        phone: emp1,
        date: getCurrentDate(),
        reminderId: LEGACY_REM_ID,
        kind: 'INITIAL',
        slotTime: '08:00',
        status: 'QUEUED',
        botId: null,
      },
    });
    const legacyNotif = await prisma.notification.create({
      data: {
        phone: emp1,
        message: 'Legacy notif',
        status: 'SENT',
        botId: null,
      },
    });
    await prisma.pendingReminderContext.create({
      data: {
        phone: emp1,
        date: getCurrentDate(),
        reminderId: LEGACY_REM_ID,
        waMessageId: `legacy-wa-${RUN}`,
        botId: null,
      },
    });
    // Legacy unscoped 463 block and notification msgid map
    await blockReachOut(empBlockedLegacy, 60_000);
    await setNotificationMsgId(`legacy-ack-${RUN}`, legacyNotif.id, 60_000);

    // 2. Run upgrade adoption + backfill TWICE -> idempotent, zero duplicate bots, zero re-pairing!
    const botsBeforeCount = await prisma.whatsappBot.count();
    await adoptOriginalWhatsappBot({ phone: '6280000000001' });
    await backfillSenderBindings();
    await adoptOriginalWhatsappBot({ phone: '6280000000001' });
    await backfillSenderBindings();
    assert.equal(await prisma.whatsappBot.count(), botsBeforeCount, 'twice-run upgrade must not create duplicate bots');

    const backfilledRem = await prisma.reminderDefinition.findUnique({ where: { id: LEGACY_REM_ID } });
    const backfilledDel = await prisma.reminderDelivery.findUnique({ where: { id: legacyDelivery.id } });
    const backfilledNotif = await prisma.notification.findUnique({ where: { id: legacyNotif.id } });
    const backfilledPending = await prisma.pendingReminderContext.findUnique({
      where: { phone_date_reminderId: { phone: emp1, date: getCurrentDate(), reminderId: LEGACY_REM_ID } },
    });
    assert.equal(backfilledRem?.botId, DEFAULT_BOT_ID);
    assert.equal(backfilledDel?.botId, DEFAULT_BOT_ID);
    assert.equal(backfilledNotif?.botId, DEFAULT_BOT_ID);
    assert.equal(backfilledPending?.botId, DEFAULT_BOT_ID);

    // 3. Enable secondary Bot B -> verify legacy 463 & legacy msgid map belong ONLY to bot_default!
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Cutover B',
        sessionId: `session_cutover_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });

    assert.equal(await isReachOutBlocked(empBlockedLegacy, DEFAULT_BOT_ID), true);
    assert.equal(await isReachOutBlocked(empBlockedLegacy, BOT_B_ID), false, 'legacy 463 block must not leak onto Bot B');
    assert.equal(await takeNotificationMsgId(`legacy-ack-${RUN}`, BOT_B_ID), null, 'Bot B must not consume legacy unscoped receipt');
    assert.equal(await takeNotificationMsgId(`legacy-ack-${RUN}`, DEFAULT_BOT_ID), legacyNotif.id, 'bot_default consumes legacy unscoped receipt once');
    assert.equal(await takeNotificationMsgId(`legacy-ack-${RUN}`, DEFAULT_BOT_ID), null, 'second consume must return null');

    // 4. Legacy job WITHOUT payload.botId resolves via durable delivery row (bot_default), while conflicting payload stops!
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_cutover_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    await reminderQueueTest.processReminderJob({
      id: `cutover-legacy-job-${RUN}`,
      data: {
        kind: 'initial',
        phone: emp1,
        reminderId: LEGACY_REM_ID,
        name: 'Pegawai Cutover 1',
        maxFollowups: 0,
        date: getCurrentDate(),
        deliveryId: legacyDelivery.id,
        expiresAtMs: Date.now() + 60_000,
      },
    } as unknown as Job<ReminderJobPayload>);
    assert.equal((await prisma.reminderDelivery.findUnique({ where: { id: legacyDelivery.id } }))?.status, 'SENT');
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 1);

    // Conflicting sender stops with FAILED sender_conflict and zero sends!
    const conflictDel = await prisma.reminderDelivery.create({
      data: {
        phone: emp1,
        date: getCurrentDate(),
        reminderId: LEGACY_REM_ID,
        kind: 'INITIAL',
        slotTime: 'test',
        status: 'QUEUED',
        botId: DEFAULT_BOT_ID,
      },
    });
    await reminderQueueTest.processReminderJob({
      id: `cutover-conflict-job-${RUN}`,
      data: {
        kind: 'initial',
        phone: emp1,
        reminderId: LEGACY_REM_ID,
        name: 'Pegawai Cutover 1',
        maxFollowups: 0,
        date: getCurrentDate(),
        deliveryId: conflictDel.id,
        botId: BOT_B_ID,
        expiresAtMs: Date.now() + 60_000,
      },
    } as unknown as Job<ReminderJobPayload>);
    const afterConflict = await prisma.reminderDelivery.findUnique({ where: { id: conflictDel.id } });
    assert.equal(afterConflict?.status, 'FAILED');
    assert.equal(afterConflict?.lastError, 'sender_conflict');

    // 5. Two independent senders (A and B) across restart: verify emp1 on B, send reminder on B, close/reopen queues, confirm reply on B.
    await db.promoteUserToVerified(emp1, BOT_B_ID);
    await prisma.reminderDefinition.create({
      data: {
        id: MULTI_REM_B_ID,
        scope: 'organization',
        title: 'Cutover Bot B Reminder',
        time: '11:00',
        days: [0, 1, 2, 3, 4, 5, 6],
        messageTemplate: 'Halo dari B {name}',
        ackMode: 'any_reply',
        target: 'custom',
        maxFollowups: 0,
        isActive: true,
        botId: BOT_B_ID,
      },
    });
    const delBId = await dispatchInitial({
      mode: 'scheduled',
      phone: emp1,
      reminderId: MULTI_REM_B_ID,
      name: 'Pegawai Cutover 1',
      maxFollowups: 0,
      date: getCurrentDate(),
      slotTime: '11:00',
      botId: BOT_B_ID,
    });
    assert.ok(delBId);
    // Simulate process restart between enqueue and worker execution.
    await closeReminderQueue();
    const jobB = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).find(
      (j) => j.data.kind === 'initial' && j.data.deliveryId === delBId,
    );
    assert.ok(jobB);
    if (jobB.id) queuedReminderJobs.push(jobB.id);
    await reminderQueueTest.processReminderJob(jobB as unknown as Job<ReminderJobPayload>);
    await jobB.remove();
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 1);

    // Reply in chat B completes ONLY MULTI_REM_B_ID, leaving LEGACY_REM_ID on A unconfirmed!
    await handleMessage({
      from: `${emp1}@s.whatsapp.net`,
      body: 'siap',
      botId: BOT_B_ID,
      reply: async () => null,
    });
    assert.ok(await db.getReminderCompletion(emp1, MULTI_REM_B_ID, getCurrentDate()));
    assert.equal(await db.getReminderCompletion(emp1, LEGACY_REM_ID, getCurrentDate()), null);
  });

  test('combined-mode observes live simulated worker state while split-mode proxies selected bot and scheduler rejects /wa/*', async () => {
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Split B',
        sessionId: `session_cutover_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({
      botId: BOT_B_ID,
      sessionId: `session_cutover_b_${RUN}`,
      phone: BOT_B_PHONE,
      isReady: false,
      qr: 'cutover-qr-b',
      pairingCode: '5555-6666',
    });

    // 1. Combined mode (REMINDER_ROLE=all) directly observes the simulated worker state!
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    const combinedQr = await app.inject({
      method: 'GET',
      url: `/api/v1/wa/bots/${BOT_B_ID}/qr`,
      cookies: who.admin.cookies,
    });
    assert.equal(combinedQr.statusCode, 200, combinedQr.body);
    assert.equal(combinedQr.json().botId, BOT_B_ID);
    assert.equal(combinedQr.json().pairing.code, '5555-6666');

    // 2. Split mode (REMINDER_ROLE=web) proxies selected bot to standalone worker health server (no web bundle needed in worker/scheduler)!
    const token = `cutover-tok-${RUN}`;
    (env as { HEALTH_TOKEN: string }).HEALTH_TOKEN = token;
    const workerServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: createHealthHandler({ ownsWhatsapp: true }),
    });
    const schedulerServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: createHealthHandler({ ownsWhatsapp: false }),
    });

    try {
      (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
      (env as { WORKER_HEALTH_URL: string }).WORKER_HEALTH_URL = `http://127.0.0.1:${workerServer.port}`;

      const splitQr = await app.inject({
        method: 'GET',
        url: `/api/v1/wa/bots/${BOT_B_ID}/qr`,
        cookies: who.admin.cookies,
      });
      assert.equal(splitQr.statusCode, 200, splitQr.body);
      assert.equal(splitQr.json().botId, BOT_B_ID);
      assert.equal(splitQr.json().pairing.code, '5555-6666');

      const splitBots = await app.inject({
        method: 'GET',
        url: '/api/v1/wa/bots',
        cookies: who.admin.cookies,
      });
      assert.equal(splitBots.statusCode, 200, splitBots.body);
      const botBView = splitBots.json().bots.find((b: { id: string }) => b.id === BOT_B_ID);
      assert.equal(botBView?.connectionState, 'qr');

      // Scheduler health server starts without web bundle and returns 404 on /wa/qr & /wa/bots/*/reconnect!
      const schedQr = await fetch(`http://127.0.0.1:${schedulerServer.port}/wa/qr?botId=${BOT_B_ID}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(schedQr.status, 404);
      const schedReconnect = await fetch(`http://127.0.0.1:${schedulerServer.port}/wa/bots/${BOT_B_ID}/reconnect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(schedReconnect.status, 404);
      const schedLive = await fetch(`http://127.0.0.1:${schedulerServer.port}/livez`);
      assert.equal(schedLive.status, 200);
    } finally {
      workerServer.stop(true);
      schedulerServer.stop(true);
    }
  });
});
