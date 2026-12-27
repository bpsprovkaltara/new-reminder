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
import { env } from '../../src/config/env';
import { getCurrentDate } from '../../src/config/time';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import {
  closeReminderQueue,
  enqueueHealthReport,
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
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_primary_b_${RUN}`;

describe('#127 choose the primary bot for system messages (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdPhones: string[] = [];
  const previousRole = env.REMINDER_ROLE;

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Utama Baru B',
        sessionId: `session_primary_b_${RUN}`,
        phone: `62833${String(RUN).slice(-8)}`,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active' },
    });
  });

  const queuedJobIds: Array<{ queue: 'reminder' | 'notification'; id: string }> = [];

  afterEach(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    waTest.multiBot.disable();
    for (const item of queuedJobIds.splice(0)) {
      const q = item.queue === 'reminder' ? getReminderQueue() : getNotificationQueue();
      const job = await q.getJob(item.id);
      if (job) await job.remove().catch(() => {});
    }
    await db.setPrimaryWhatsappBot(DEFAULT_BOT_ID);
    await closeReminderQueue();
    await closeNotificationQueue();
  });

  afterAll(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = previousRole;
    const prisma = getPrisma();
    await db.setPrimaryWhatsappBot(DEFAULT_BOT_ID);
    for (const phone of createdPhones) {
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
    await who?.remove();
    await app.close();
  });

  test('switching primary from A to B keeps queued health report & unkeyed notification on A, routes new ones to B, never falls back on disconnect, and keeps /status pairing-free', async () => {
    const prisma = getPrisma();
    const adminPhone = uniquePhone();
    const empPhone = uniquePhone();
    createdPhones.push(adminPhone, empPhone);
    await db.upsertUser(adminPhone, 'Admin Primary', 'admin');
    await db.upsertUser(empPhone, 'Pegawai Primary', 'user');
    await db.promoteUserToVerified(empPhone);

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_primary_b_${RUN}`, phone: `62833${String(RUN).slice(-8)}`, isReady: true, qr: 'secret-qr-b', pairingCode: '9999-8888' });

    // 1. Queue health report #1 and unkeyed admin notification #1 while primary is A.
    const slot1 = `daily:${getCurrentDate()}:06:00:${RUN}`;
    await enqueueHealthReport({
      date: getCurrentDate(),
      slotKey: slot1,
      report: 'Health #1: {wa_status}',
    });
    const hrJob1 = await getReminderQueue().getJob(`health_report|${slot1.replace(/:/g, '_')}`);
    assert.ok(hrJob1);
    if (hrJob1.id) queuedJobIds.push({ queue: 'reminder', id: hrJob1.id });
    assert.equal('botId' in hrJob1.data ? hrJob1.data.botId : undefined, DEFAULT_BOT_ID);

    const notif1 = await createNotification(
      { phone: empPhone, message: 'Admin unkeyed #1', priority: 'urgent' },
      { kind: 'admin', adminId: who.admin.id, email: 'admin@test.local' },
    );
    const notifJob1 = (
      await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized'])
    ).find((j) => j.data.notificationId === notif1.notification.id);
    assert.ok(notifJob1);
    if (notifJob1.id) queuedJobIds.push({ queue: 'notification', id: notifJob1.id });
    assert.equal(notifJob1.data.botId, DEFAULT_BOT_ID);

    // 2. Unauthorized callers and API keys cannot switch primary or inspect pairing data.
    assertApiError(
      await app.inject({ method: 'PATCH', url: '/api/v1/wa/primary', payload: { botId: BOT_B_ID } }),
      401,
      'unauthorized',
    );
    assertApiError(
      await app.inject({ method: 'PATCH', url: '/api/v1/wa/primary', headers: who.key.all, payload: { botId: BOT_B_ID } }),
      403,
      'forbidden',
    );

    // 3. Switch primary from A to B via audited adminWrite Start route.
    const switchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/wa/primary',
      ...who.admin.write,
      payload: { botId: BOT_B_ID },
    });
    assert.equal(switchRes.statusCode, 200, switchRes.body);
    assert.equal(switchRes.headers['cache-control'], 'no-store');
    assert.equal(switchRes.json().primaryBotId, BOT_B_ID);
    assert.equal(switchRes.json().bot.isPrimary, true);

    const audit = await prisma.adminAuditLog.findFirst({
      where: { actorAdminId: who.admin.id, action: 'whatsapp_bot_set_primary', targetId: BOT_B_ID },
    });
    assert.ok(audit);

    // 4. Process already-queued health report #1 & notification #1 -> BOTH stay on A!
    await reminderQueueTest.processReminderJob(hrJob1 as unknown as Job<ReminderJobPayload>);
    await hrJob1.remove();
    await notifQueueTest.processNotificationJob(notifJob1 as unknown as Job<NotificationJobPayload>);
    await notifJob1.remove();

    assert.ok(waTest.multiBot.getSent(DEFAULT_BOT_ID).length >= 2, 'existing queued sends must stay on A');
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 0);

    // 5. Queue NEW health report #2 and NEW unkeyed notification #2 -> BOTH capture B!
    const slot2 = `daily:${getCurrentDate()}:07:00:${RUN}`;
    await enqueueHealthReport({
      date: getCurrentDate(),
      slotKey: slot2,
      report: 'Health #2: {wa_status}',
    });
    const hrJob2 = await getReminderQueue().getJob(`health_report|${slot2.replace(/:/g, '_')}`);
    assert.ok(hrJob2);
    if (hrJob2.id) queuedJobIds.push({ queue: 'reminder', id: hrJob2.id });
    assert.equal('botId' in hrJob2.data ? hrJob2.data.botId : undefined, BOT_B_ID);

    const notif2 = await createNotification(
      { phone: empPhone, message: 'Admin unkeyed #2', priority: 'urgent' },
      { kind: 'admin', adminId: who.admin.id, email: 'admin@test.local' },
    );
    const notifJob2 = (
      await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized'])
    ).find((j) => j.data.notificationId === notif2.notification.id);
    assert.ok(notifJob2);
    if (notifJob2.id) queuedJobIds.push({ queue: 'notification', id: notifJob2.id });
    assert.equal(notifJob2.data.botId, BOT_B_ID);

    await reminderQueueTest.processReminderJob(hrJob2 as unknown as Job<ReminderJobPayload>);
    await hrJob2.remove();
    await notifQueueTest.processNotificationJob(notifJob2 as unknown as Job<NotificationJobPayload>);
    await notifJob2.remove();
    assert.ok(waTest.multiBot.getSent(BOT_B_ID).length >= 2, 'new unassigned sends must use B');

    // 6. Disconnecting B never silently falls back to A; /api/v1/status with read key reflects B with NO pairing secrets.
    waTest.multiBot.setReady(BOT_B_ID, false);
    waTest.multiBot.setQr(BOT_B_ID, 'secret-qr-b', '9999-8888');

    const statusRead = await app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: who.key.read,
    });
    assert.equal(statusRead.statusCode, 200, statusRead.body);
    assert.equal(statusRead.json().whatsapp, 'disconnected');
    assert.equal(statusRead.json().pairing.code, null);
    assert.equal(statusRead.json().pairing.phone, null);
    assert.ok(!statusRead.body.includes('9999-8888') && !statusRead.body.includes('secret-qr-b'));

    // Admin QR reads B's pairing code, while worker outage returns unreachable / 502 cleanly.
    const adminQr = await app.inject({ method: 'GET', url: '/api/v1/wa/qr', cookies: who.admin.cookies });
    assert.equal(adminQr.statusCode, 200);
    assert.equal(adminQr.json().pairing.code, '9999-8888');

    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('down', { status: 503 })) as typeof fetch;
    try {
      const statusUnreachable = await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: who.key.read,
      });
      assert.equal(statusUnreachable.statusCode, 200);
      assert.equal(statusUnreachable.json().whatsapp, 'unreachable');
      assert.equal(statusUnreachable.json().pairing.code, null);

      const waStatusUnavail = await app.inject({
        method: 'GET',
        url: '/api/v1/wa/status',
        cookies: who.admin.cookies,
      });
      assert.equal(waStatusUnavail.statusCode, 502);
      assert.equal(waStatusUnavail.json().error, 'worker_status_unavailable');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
