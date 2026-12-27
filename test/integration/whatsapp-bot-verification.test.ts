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
  closeReminderQueue,
  getReminderQueue,
  _test as reminderQueueTest,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import {
  closeNotificationQueue,
  _test as notifQueueTest,
  type NotificationJobPayload,
} from '../../src/queues/notification-queue';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_verify_b_${RUN}`;
const BOT_B_PHONE = `62844${String(RUN).slice(-8)}`;
const BOT_C_ID = `bot_verify_c_${RUN}`;
const BOT_C_PHONE = `62845${String(RUN).slice(-8)}`;
const BOT_DISABLED_ID = `bot_verify_off_${RUN}`;

describe('#122 per-bot verification and activation invitations (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdPhones: string[] = [];
  const createdMenaraIds: string[] = [];
  const queuedJobIds: string[] = [];

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Layanan B',
        sessionId: `session_verify_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });
    await prisma.whatsappBot.upsert({
      where: { id: BOT_C_ID },
      create: {
        id: BOT_C_ID,
        name: 'Bot Layanan C',
        sessionId: `session_verify_c_${RUN}`,
        phone: BOT_C_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_C_PHONE },
    });
    await prisma.whatsappBot.upsert({
      where: { id: BOT_DISABLED_ID },
      create: {
        id: BOT_DISABLED_ID,
        name: 'Bot Nonaktif',
        sessionId: `session_verify_off_${RUN}`,
        phone: `62846${String(RUN).slice(-8)}`,
        status: 'disabled',
        pairedAt: new Date(),
      },
      update: { status: 'disabled' },
    });
  });

  afterEach(async () => {
    waTest.multiBot.disable();
    for (const jobId of queuedJobIds.splice(0)) {
      const job = await getReminderQueue().getJob(jobId);
      if (job) await job.remove().catch(() => {});
    }
    await closeReminderQueue();
    await closeNotificationQueue();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await clearReachOut(phone, DEFAULT_BOT_ID);
      await clearReachOut(phone, BOT_B_ID);
      await clearReachOut(phone, BOT_C_ID);
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    for (const id of createdMenaraIds) {
      await prisma.menaraPegawai.deleteMany({ where: { id } });
    }
    await prisma.whatsappBot.deleteMany({
      where: { id: { in: [BOT_B_ID, BOT_C_ID, BOT_DISABLED_ID] } },
    });
    await who?.remove();
    await app.close();
  });

  test('employee verified on A starts cold on B, can be invited & verified on B independently, and never bypasses 463', async () => {
    const prisma = getPrisma();
    const empPhone = uniquePhone();
    const blockedPhone = uniquePhone();
    const empMenaraId = `menara_v_${RUN}_1`;
    const blockedMenaraId = `menara_v_${RUN}_2`;
    createdPhones.push(empPhone, blockedPhone);
    createdMenaraIds.push(empMenaraId, blockedMenaraId);

    await prisma.menaraPegawai.createMany({
      data: [
        { id: empMenaraId, nip: `1991${String(RUN).slice(-6)}`, namaLengkap: 'Pegawai Verified A', status: 'AKTIF', nomorHp: empPhone },
        { id: blockedMenaraId, nip: `1992${String(RUN).slice(-6)}`, namaLengkap: 'Pegawai Blocked B', status: 'AKTIF', nomorHp: blockedPhone },
      ],
    });
    await prisma.user.createMany({
      data: [
        { phone: empPhone, name: 'Pegawai Verified A', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date(), menaraPegawaiId: empMenaraId },
        { phone: blockedPhone, name: 'Pegawai Blocked B', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date(), menaraPegawaiId: blockedMenaraId },
      ],
    });

    // 1. Inspect statuses on A vs B: verified on A, cold on B.
    const listA = await app.inject({
      method: 'GET',
      url: `/api/v1/users?q=${empPhone}&botId=${DEFAULT_BOT_ID}`,
      cookies: who.admin.cookies,
    });
    assert.equal(listA.statusCode, 200);
    assert.equal(listA.json().users[0].contactTrust, 'verified');

    const listB = await app.inject({
      method: 'GET',
      url: `/api/v1/users?q=${empPhone}&botId=${BOT_B_ID}`,
      cookies: who.admin.cookies,
    });
    assert.equal(listB.statusCode, 200);
    assert.equal(listB.json().users[0].contactTrust, 'cold');

    const countA = await app.inject({
      method: 'GET',
      url: `/api/v1/users/menara-pending-invite-count?botId=${DEFAULT_BOT_ID}`,
      cookies: who.admin.cookies,
    });
    const countB = await app.inject({
      method: 'GET',
      url: `/api/v1/users/menara-pending-invite-count?botId=${BOT_B_ID}`,
      cookies: who.admin.cookies,
    });
    assert.ok(countB.json().count >= countA.json().count + 2, 'B should see both Menara employees as pending invite');

    // 2. Unknown sender and disabled bot are rejected.
    assertApiError(
      await app.inject({
        method: 'GET',
        url: `/api/v1/users?botId=bot_unknown_${RUN}`,
        cookies: who.admin.cookies,
      }),
      404,
      'bot_not_found',
    );
    assertApiError(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${empPhone}/activation-invite`,
        ...who.admin.write,
        payload: { botId: `bot_unknown_${RUN}` },
      }),
      404,
      'bot_not_found',
    );
    assertApiError(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${empPhone}/activation-invite`,
        ...who.admin.write,
        payload: { botId: BOT_DISABLED_ID },
      }),
      409,
      'bot_disabled',
    );
    // Already verified on A -> rejected for A.
    assertApiError(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${empPhone}/activation-invite`,
        ...who.admin.write,
        payload: { botId: DEFAULT_BOT_ID },
      }),
      409,
      'already_verified',
    );

    // 3. 463 restriction on B blocks single invite, bulk invite, and transactional notification on B.
    await blockReachOut(blockedPhone, 60_000, BOT_B_ID);
    assertApiError(
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${blockedPhone}/activation-invite`,
        ...who.admin.write,
        payload: { botId: BOT_B_ID },
      }),
      409,
      'reachout_restricted',
    );

    // 4. Bulk invite via B invites empPhone, skips blockedPhone with reachout_restricted, and audits botId.
    const bulkInvite = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk-action',
      ...who.admin.write,
      payload: { action: 'invite', phones: [empPhone, blockedPhone], botId: BOT_B_ID },
    });
    assert.equal(bulkInvite.statusCode, 200, bulkInvite.body);
    assert.deepEqual(bulkInvite.json().succeeded, [empPhone]);
    assert.deepEqual(bulkInvite.json().skipped, [{ phone: blockedPhone, reason: 'reachout_restricted' }]);

    const inviteAudit = await prisma.adminAuditLog.findFirst({
      where: { actorAdminId: who.admin.id, action: 'user_activation_invite', targetId: empPhone },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(inviteAudit);
    assert.equal((inviteAudit.metadata as Record<string, unknown>).botId, BOT_B_ID);

    // Unrelated bulk action still works without botId.
    const bulkDeact = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk-action',
      ...who.admin.write,
      payload: { action: 'deactivate', phones: [blockedPhone] },
    });
    assert.equal(bulkDeact.statusCode, 200);
    assert.deepEqual(bulkDeact.json().succeeded, [blockedPhone]);
    await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk-action',
      ...who.admin.write,
      payload: { action: 'activate', phones: [blockedPhone] },
    });

    // 5. Process queued activation invite on simulated Bot B: greeting & vCard sent via B with B's number!
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_verify_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    const inviteJobs = await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized']);
    const empInviteJob = inviteJobs.find(
      (j) => j.data.kind === 'activation_invite' && j.data.phone === empPhone && j.data.botId === BOT_B_ID,
    );
    assert.ok(empInviteJob);
    if (empInviteJob.id) queuedJobIds.push(empInviteJob.id);

    await reminderQueueTest.processReminderJob(empInviteJob as unknown as Job<ReminderJobPayload>);
    await empInviteJob.remove();

    const sentByB = waTest.multiBot.getSent(BOT_B_ID);
    assert.equal(sentByB.length, 2, 'greeting + vCard should be sent on Bot B');
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 0);
    const vcardText = JSON.stringify(sentByB[1]!.content);
    assert.ok(vcardText.includes(BOT_B_PHONE), `expected Bot B phone in vCard, got ${vcardText}`);

    // 6. Transactional notification via B to cold empPhone appends Bot B's activation prompt; blockedPhone on B is FAILED.
    const notifColdB = await db.createNotificationQueued({
      phone: empPhone,
      message: 'Transaksional dari B',
      botId: BOT_B_ID,
    });
    await notifQueueTest.processNotificationJob({
      id: `notif-cold-b-${RUN}`,
      data: {
        notificationId: notifColdB.id,
        phone: empPhone,
        message: 'Transaksional dari B',
        botId: BOT_B_ID,
        expiresAtMs: Date.now() + 60_000,
      },
    } as unknown as Job<NotificationJobPayload>);
    const sentNotifB = waTest.multiBot.getSent(BOT_B_ID)[2];
    assert.ok(sentNotifB && typeof sentNotifB.content === 'string');
    assert.ok(sentNotifB.content.includes(`https://wa.me/${BOT_B_PHONE}`), `expected Bot B prompt, got ${sentNotifB.content}`);

    const notifBlockedB = await db.createNotificationQueued({
      phone: blockedPhone,
      message: 'Blocked on B',
      botId: BOT_B_ID,
    });
    await notifQueueTest.processNotificationJob({
      id: `notif-blocked-b-${RUN}`,
      data: {
        notificationId: notifBlockedB.id,
        phone: blockedPhone,
        message: 'Blocked on B',
        botId: BOT_B_ID,
        expiresAtMs: Date.now() + 60_000,
      },
    } as unknown as Job<NotificationJobPayload>);
    assert.equal((await db.getNotification(notifBlockedB.id))?.status, 'FAILED');
    assert.equal((await db.getNotification(notifBlockedB.id))?.lastError, 'reachout_restricted');

    // 7. Employee messages Bot B -> promotes ONLY (empPhone, BOT_B_ID); Bot C remains cold; reconnect keeps trust!
    const replies: string[] = [];
    await handleMessage({
      from: `${empPhone}@s.whatsapp.net`,
      body: 'Halo',
      botId: BOT_B_ID,
      reply: async (text: string) => {
        replies.push(text);
        return null;
      },
    });
    assert.ok(replies.some((r) => r.includes('terverifikasi')));
    assert.equal(await db.isUserVerifiedForBot(empPhone, DEFAULT_BOT_ID), true);
    assert.equal(await db.isUserVerifiedForBot(empPhone, BOT_B_ID), true);
    assert.equal(await db.isUserVerifiedForBot(empPhone, BOT_C_ID), false);

    // Simulate Bot B disconnect + reconnect -> trust persists in DB.
    waTest.multiBot.setReady(BOT_B_ID, false);
    waTest.multiBot.setReady(BOT_B_ID, true);
    assert.equal(await db.isUserVerifiedForBot(empPhone, BOT_B_ID), true);

    const listBAfter = await app.inject({
      method: 'GET',
      url: `/api/v1/users?q=${empPhone}&botId=${BOT_B_ID}`,
      cookies: who.admin.cookies,
    });
    assert.equal(listBAfter.json().users[0].contactTrust, 'verified');
    const listCAfter = await app.inject({
      method: 'GET',
      url: `/api/v1/users?q=${empPhone}&botId=${BOT_C_ID}`,
      cookies: who.admin.cookies,
    });
    assert.equal(listCAfter.json().users[0].contactTrust, 'cold');
  });
});
