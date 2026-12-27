import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

import {
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';
import { uniquePhone } from './support/real-deps';
import { getPrisma } from '../../src/infra/prisma';
import { getCurrentDate } from '../../src/config/time';
import * as db from '../../src/db/database';
import { blockReachOut, clearReachOut, isReachOutBlocked } from '../../src/infra/reachout-suppression';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import {
  backfillSenderBindings,
  DEFAULT_BOT_ID,
} from '../../src/services/whatsapp-bot.service';
import { dispatchInitial } from '../../src/modules/reminder-delivery';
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
import { createNotification } from '../../src/services/notification-intake.service';
import { _test as waTest } from '../../src/modules/whatsapp';
import { PERSONAL_REMINDER_MASKED_TITLE } from '../../src/web/mappers';

const RUN = Date.now();
const SECOND_BOT_ID = `bot_b_${RUN}`;

describe('#118 keep existing deliveries and assignments on their original bot (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdPhones: string[] = [];
  const createdReminderIds: string[] = [];
  const createdApiKeyIds: string[] = [];

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: SECOND_BOT_ID },
      create: {
        id: SECOND_BOT_ID,
        name: 'Bot Pelaporan B',
        sessionId: `session_b_${RUN}`,
        phone: `62899${String(RUN).slice(-8)}`,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { name: 'Bot Pelaporan B', status: 'active' },
    });
  });

  afterEach(async () => {
    waTest.setSendMessageOverride(null);
    waTest.setIsReady(false);
    // Restore default primary selection.
    await db.setPrimaryWhatsappBot(DEFAULT_BOT_ID);
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await db.setPrimaryWhatsappBot(DEFAULT_BOT_ID);
    for (const id of createdReminderIds) {
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } });
      await prisma.autoResendState.deleteMany({ where: { reminderId: id } });
      await prisma.reminderCompletion.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of createdPhones) {
      await clearReachOut(phone);
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    if (createdApiKeyIds.length > 0) {
      await prisma.apiKey.deleteMany({ where: { id: { in: createdApiKeyIds } } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: SECOND_BOT_ID } });
    await closeReminderQueue();
    await closeNotificationQueue();
    await who?.remove();
    await app.close();
  });

  test('repeatable backfill binds unbound records across all 6 tables once and preserves verification, restrictions, and reassignments', async () => {
    const prisma = getPrisma();
    const phone = uniquePhone();
    createdPhones.push(phone);
    const today = getCurrentDate();

    await db.upsertUser(phone, 'Pegawai Upgrade', 'user');
    await db.promoteUserToVerified(phone);
    await blockReachOut(phone, 60_000);

    const legacyReminderId = `legacy_rem_${RUN}`;
    const reassignedReminderId = `reassigned_rem_${RUN}`;
    createdReminderIds.push(legacyReminderId, reassignedReminderId);

    await prisma.reminderDefinition.create({
      data: {
        id: legacyReminderId,
        title: 'Absen Legacy',
        time: '07:30',
        messageTemplate: 'Halo {name}',
        botId: null,
      },
    });
    await prisma.reminderDefinition.create({
      data: {
        id: reassignedReminderId,
        title: 'Laporan B',
        time: '09:00',
        messageTemplate: 'Halo {name}',
        botId: SECOND_BOT_ID,
      },
    });

    const rawKey = `nrk_legacy_${RUN}_000000000000`;
    const keyRow = await prisma.apiKey.create({
      data: {
        name: `legacy-key-${RUN}`,
        keyPrefix: rawKey.slice(0, 12),
        keyHash: hashApiKey(rawKey),
        scopes: ['read', 'write'],
        botId: null,
      },
    });
    createdApiKeyIds.push(keyRow.id);

    const delRow = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: legacyReminderId,
        kind: 'INITIAL',
        slotTime: '07:30',
        status: 'QUEUED',
        botId: null,
      },
    });
    const notifRow = await prisma.notification.create({
      data: {
        phone,
        message: 'Notifikasi legacy',
        status: 'QUEUED',
        idempotencyKey: `legacy-notif-${RUN}`,
        botId: null,
      },
    });
    await prisma.autoResendState.create({
      data: {
        phone,
        date: today,
        reminderId: legacyReminderId,
        followupCount: 0,
        maxFollowups: 1,
        nextRunAt: new Date(Date.now() + 60_000).toISOString(),
        name: 'Pegawai Upgrade',
        reminderTitle: 'Absen Legacy',
        botId: null,
      },
    });
    await prisma.pendingReminderContext.create({
      data: {
        phone,
        date: today,
        reminderId: legacyReminderId,
        waMessageId: 'wa-legacy-1',
        botId: null,
      },
    });

    const first = await backfillSenderBindings({ sessionId: 'default' });
    assert.equal(first.originalBotId, DEFAULT_BOT_ID);
    assert.ok(first.reminderDefinitions >= 1);
    assert.ok(first.apiKeys >= 1);
    assert.ok(first.reminderDeliveries >= 1);
    assert.ok(first.notifications >= 1);
    assert.ok(first.autoResendStates >= 1);
    assert.ok(first.pendingReminderContexts >= 1);

    // Second run is a clean no-op across all 6 tables.
    const second = await backfillSenderBindings({ sessionId: 'default' });
    assert.equal(second.reminderDefinitions, 0);
    assert.equal(second.apiKeys, 0);
    assert.equal(second.reminderDeliveries, 0);
    assert.equal(second.notifications, 0);
    assert.equal(second.autoResendStates, 0);
    assert.equal(second.pendingReminderContexts, 0);

    // Bound rows carry original bot; already-assigned row keeps SECOND_BOT_ID.
    assert.equal((await prisma.reminderDefinition.findUnique({ where: { id: legacyReminderId } }))?.botId, DEFAULT_BOT_ID);
    assert.equal((await prisma.reminderDefinition.findUnique({ where: { id: reassignedReminderId } }))?.botId, SECOND_BOT_ID);
    assert.equal((await prisma.apiKey.findUnique({ where: { id: keyRow.id } }))?.botId, DEFAULT_BOT_ID);
    assert.equal((await prisma.reminderDelivery.findUnique({ where: { id: delRow.id } }))?.botId, DEFAULT_BOT_ID);
    assert.equal((await prisma.notification.findUnique({ where: { id: notifRow.id } }))?.botId, DEFAULT_BOT_ID);
    assert.equal(
      (await prisma.autoResendState.findUnique({ where: { phone_date_reminderId: { phone, date: today, reminderId: legacyReminderId } } }))?.botId,
      DEFAULT_BOT_ID,
    );
    assert.equal(
      (await prisma.pendingReminderContext.findUnique({ where: { phone_date_reminderId: { phone, date: today, reminderId: legacyReminderId } } }))?.botId,
      DEFAULT_BOT_ID,
    );

    // Existing verification and 463 restriction stay intact during transition.
    const userAfter = await db.getUser(phone);
    assert.equal(userAfter?.contactTrust, 'verified');
    assert.equal(await isReachOutBlocked(phone), true);
  });

  test('legacy jobs resolve through durable rows, unmatched or conflicting work stops without primary fallback, and restart drains once', async () => {
    const prisma = getPrisma();
    const phone = uniquePhone();
    createdPhones.push(phone);
    const today = getCurrentDate();
    await db.upsertUser(phone, 'Pegawai Restart', 'user');
    await db.promoteUserToVerified(phone);

    const remId = `restart_rem_${RUN}`;
    createdReminderIds.push(remId);
    await prisma.reminderDefinition.create({
      data: {
        id: remId,
        title: 'Pengingat Pagi',
        time: '07:25',
        messageTemplate: 'Halo {name}',
        botId: DEFAULT_BOT_ID,
      },
    });

    // Switch primary to SECOND_BOT_ID to prove legacy & conflict/unmatched jobs NEVER fall back to current primary!
    await db.setPrimaryWhatsappBot(SECOND_BOT_ID);

    const sentLog: Array<{ botId?: string; phone: string }> = [];
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async (targetPhone, _content, opts) => {
      sentLog.push({ botId: opts.botId, phone: targetPhone });
      return { key: { id: `wa-msg-${sentLog.length}` } };
    });

    // 1. Legacy reminder job (no botId in payload) resolves via durable delivery row (DEFAULT_BOT_ID), NOT current primary (SECOND_BOT_ID).
    const legacyDelivery = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: remId,
        kind: 'INITIAL',
        slotTime: 'test',
        status: 'QUEUED',
        botId: DEFAULT_BOT_ID,
      },
    });
    const legacyRemJob = {
      id: `legacy-rem-job-${RUN}`,
      data: {
        kind: 'initial',
        phone,
        reminderId: remId,
        name: 'Pegawai Restart',
        maxFollowups: 1,
        date: today,
        expiresAtMs: Date.now() + 300_000,
        deliveryId: legacyDelivery.id,
        adhoc: true,
      } satisfies ReminderJobPayload,
    } as unknown as Job<ReminderJobPayload>;

    await reminderQueueTest.processReminderJob(legacyRemJob);
    // Re-running after simulated restart drains 0 additional sends (already final SENT).
    await reminderQueueTest.processReminderJob(legacyRemJob);
    assert.equal(sentLog.length, 1);
    assert.equal(sentLog[0]?.botId, DEFAULT_BOT_ID);

    // 2. Unmatched delivery (botId: null on durable row + no payload botId) stops with FAILED sender_unmatched.
    const unmatchedDelivery = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: remId,
        kind: 'INITIAL',
        slotTime: 'test',
        status: 'QUEUED',
        botId: null,
      },
    });
    await reminderQueueTest.processReminderJob({
      id: `unmatched-rem-${RUN}`,
      data: {
        kind: 'initial',
        phone,
        reminderId: remId,
        name: 'Pegawai Restart',
        maxFollowups: 0,
        date: today,
        expiresAtMs: Date.now() + 300_000,
        deliveryId: unmatchedDelivery.id,
        adhoc: true,
      },
    } as unknown as Job<ReminderJobPayload>);
    assert.equal(sentLog.length, 1, 'unmatched delivery must not send via current primary');
    const unmatchedAfter = await prisma.reminderDelivery.findUnique({ where: { id: unmatchedDelivery.id } });
    assert.equal(unmatchedAfter?.status, 'FAILED');
    assert.equal(unmatchedAfter?.lastError, 'sender_unmatched');

    // 3. Conflicting delivery (payload botId != durable botId) stops with FAILED sender_conflict.
    const conflictDelivery = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: remId,
        kind: 'INITIAL',
        slotTime: 'test',
        status: 'QUEUED',
        botId: DEFAULT_BOT_ID,
      },
    });
    await reminderQueueTest.processReminderJob({
      id: `conflict-rem-${RUN}`,
      data: {
        kind: 'initial',
        phone,
        reminderId: remId,
        name: 'Pegawai Restart',
        maxFollowups: 0,
        date: today,
        expiresAtMs: Date.now() + 300_000,
        deliveryId: conflictDelivery.id,
        botId: SECOND_BOT_ID,
        adhoc: true,
      },
    } as unknown as Job<ReminderJobPayload>);
    assert.equal(sentLog.length, 1, 'conflicting delivery must not send');
    const conflictAfter = await prisma.reminderDelivery.findUnique({ where: { id: conflictDelivery.id } });
    assert.equal(conflictAfter?.status, 'FAILED');
    assert.equal(conflictAfter?.lastError, 'sender_conflict');

    // 4. Legacy notification job resolves via durable notification row; duplicate replay after restart sends 0 times.
    const legacyNotif = await prisma.notification.create({
      data: {
        phone,
        message: 'Halo legacy notif',
        status: 'QUEUED',
        idempotencyKey: `idem-legacy-restart-${RUN}`,
        botId: DEFAULT_BOT_ID,
      },
    });
    const legacyNotifJob = {
      id: `legacy-notif-job-${RUN}`,
      data: {
        notificationId: legacyNotif.id,
        phone,
        message: 'Halo legacy notif',
        expiresAtMs: Date.now() + 300_000,
      } satisfies NotificationJobPayload,
    } as unknown as Job<NotificationJobPayload>;
    await notifQueueTest.processNotificationJob(legacyNotifJob);
    await notifQueueTest.processNotificationJob(legacyNotifJob);
    assert.equal(sentLog.length, 2);
    assert.equal(sentLog[1]?.botId, DEFAULT_BOT_ID);

    // 5. Unmatched & conflicting notifications stop without sending.
    const unmatchedNotif = await prisma.notification.create({
      data: { phone, message: 'Unmatched', status: 'QUEUED', botId: null },
    });
    await notifQueueTest.processNotificationJob({
      id: `unmatched-notif-${RUN}`,
      data: { notificationId: unmatchedNotif.id, phone, message: 'Unmatched', expiresAtMs: Date.now() + 300_000 },
    } as unknown as Job<NotificationJobPayload>);
    assert.equal(sentLog.length, 2);
    assert.equal((await prisma.notification.findUnique({ where: { id: unmatchedNotif.id } }))?.lastError, 'sender_unmatched');

    const conflictNotif = await prisma.notification.create({
      data: { phone, message: 'Conflict', status: 'QUEUED', botId: DEFAULT_BOT_ID },
    });
    await notifQueueTest.processNotificationJob({
      id: `conflict-notif-${RUN}`,
      data: {
        notificationId: conflictNotif.id,
        phone,
        message: 'Conflict',
        botId: SECOND_BOT_ID,
        expiresAtMs: Date.now() + 300_000,
      },
    } as unknown as Job<NotificationJobPayload>);
    assert.equal(sentLog.length, 2);
    assert.equal((await prisma.notification.findUnique({ where: { id: conflictNotif.id } }))?.lastError, 'sender_conflict');

    // 6. New work persists sender BEFORE enqueueing into Redis (verify durable row & BullMQ job payload).
    await db.setPrimaryWhatsappBot(DEFAULT_BOT_ID);
    const deliveryId = await dispatchInitial({
      mode: 'scheduled',
      phone,
      reminderId: remId,
      name: 'Pegawai Restart',
      maxFollowups: 1,
      date: today,
      slotTime: '07:25',
    });
    assert.ok(deliveryId);
    const queuedDel = await prisma.reminderDelivery.findUnique({ where: { id: deliveryId } });
    assert.equal(queuedDel?.botId, DEFAULT_BOT_ID);
    const remJobs = await getReminderQueue().getJobs(['waiting', 'delayed']);
    const matchedRemJob = remJobs.find((j) => 'deliveryId' in j.data && j.data.deliveryId === deliveryId);
    assert.ok(matchedRemJob);
    assert.equal('botId' in matchedRemJob.data ? matchedRemJob.data.botId : undefined, DEFAULT_BOT_ID);
    await matchedRemJob.remove();

    const accepted = await createNotification(
      { phone, message: 'Baru terikat', idempotencyKey: `idem-new-${RUN}` },
      { kind: 'admin', adminId: who.admin.id, email: 'admin@test.local' },
    );
    const notifDb = await prisma.notification.findUnique({ where: { id: accepted.notification.id } });
    assert.equal(notifDb?.botId, DEFAULT_BOT_ID);
    const notifJobs = await getNotificationQueue().getJobs(['waiting', 'delayed']);
    const matchedNotifJob = notifJobs.find((j) => j.data.notificationId === accepted.notification.id);
    assert.ok(matchedNotifJob);
    assert.equal(matchedNotifJob.data.botId, DEFAULT_BOT_ID);
    await matchedNotifJob.remove();
  });

  test('GET /api/v1/deliveries returns original sender ID and name after reassignment, paginates cleanly, masks personal content, and excludes session details', async () => {
    const prisma = getPrisma();
    const phone = uniquePhone();
    createdPhones.push(phone);
    const today = getCurrentDate();
    await db.upsertUser(phone, 'Pegawai Riwayat', 'user');

    const personalId = `personal_hist_${RUN}`;
    const secretTitle = 'Rahasia Pribadi Jangan Bocor';
    createdReminderIds.push(personalId);
    await prisma.reminderDefinition.create({
      data: {
        id: personalId,
        scope: 'personal',
        ownerPhone: phone,
        title: secretTitle,
        time: '10:00',
        messageTemplate: 'Isi pribadi rahasia sekali',
        botId: DEFAULT_BOT_ID,
      },
    });

    // Seed two deliveries: one sent by DEFAULT_BOT_ID, then definition reassigned to SECOND_BOT_ID and second delivery sent by SECOND_BOT_ID.
    const d1 = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: personalId,
        kind: 'INITIAL',
        slotTime: '10:00',
        status: 'SENT',
        botId: DEFAULT_BOT_ID,
        sentAt: new Date(Date.now() - 2_000),
        createdAt: new Date(Date.now() - 2_000),
      },
    });
    await prisma.reminderDefinition.update({
      where: { id: personalId },
      data: { botId: SECOND_BOT_ID },
    });
    const d2 = await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: personalId,
        kind: 'FOLLOWUP',
        followupSeq: 1,
        slotTime: 'followup',
        status: 'SENT',
        botId: SECOND_BOT_ID,
        sentAt: new Date(),
        createdAt: new Date(),
      },
    });

    // Paginate take=1 across both deliveries.
    const page1 = await app.inject({
      method: 'GET',
      url: `/api/v1/deliveries?phone=${phone}&take=1`,
      cookies: who.admin.cookies,
    });
    assert.equal(page1.statusCode, 200, page1.body);
    assert.ok(!page1.body.includes(secretTitle));
    assert.ok(!page1.body.includes('session_b_'));
    const p1 = page1.json() as {
      items: Array<{ id: string; botId: string | null; botName: string | null }>;
      nextCursor: string | null;
    };
    assert.equal(p1.items.length, 1);
    assert.equal(p1.items[0]?.id, d2.id);
    assert.equal(p1.items[0]?.botId, SECOND_BOT_ID);
    assert.equal(p1.items[0]?.botName, 'Bot Pelaporan B');
    assert.ok(p1.nextCursor);

    const page2 = await app.inject({
      method: 'GET',
      url: `/api/v1/deliveries?phone=${phone}&take=1&cursor=${encodeURIComponent(p1.nextCursor!)}`,
      cookies: who.admin.cookies,
    });
    assert.equal(page2.statusCode, 200, page2.body);
    const p2 = page2.json() as {
      items: Array<{ id: string; botId: string | null; botName: string | null }>;
      nextCursor: string | null;
    };
    assert.equal(p2.items.length, 1);
    assert.equal(p2.items[0]?.id, d1.id);
    // Original delivery retains original sender identity even after reminder definition was reassigned!
    assert.equal(p2.items[0]?.botId, DEFAULT_BOT_ID);
    assert.equal(p2.items[0]?.botName, 'Bot Utama');
    assert.equal(p2.nextCursor, null);

    // Personal reminder masking remains intact on /api/v1/reminders/:id too.
    const remRes = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${personalId}`,
      cookies: who.admin.cookies,
    });
    assert.equal(remRes.statusCode, 200);
    assert.equal(remRes.json().reminder.title, PERSONAL_REMINDER_MASKED_TITLE);
    assert.ok(!remRes.body.includes(secretTitle));
  });
});
