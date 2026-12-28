import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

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
import { configure as configureTime, getCurrentDate } from '../../src/config/time';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import * as waAuthRepo from '../../src/repositories/wa-auth.repository';
import {
  closeReminderQueue,
  getReminderQueue,
  startReminderWorker,
  _test as reminderQueueTest,
} from '../../src/queues/reminder-queue';
import {
  closeNotificationQueue,
  getNotificationQueue,
  startNotificationWorker,
  startNotificationWebhookWorker,
  _test as notifQueueTest,
} from '../../src/queues/notification-queue';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { wa, _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_pause_b_${RUN}`;

async function waitFor<T>(fn: () => Promise<T | null | false | undefined>, timeoutMs = 12_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

describe('#121 pause one bot without stalling other deliveries (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdPhones: string[] = [];
  const createdReminderIds: string[] = [];
  const previousRole = env.REMINDER_ROLE;

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot B Aktif',
        sessionId: `session_pause_b_${RUN}`,
        phone: `62844${String(RUN).slice(-8)}`,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active' },
    });
  });

  afterEach(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'all';
    configureTime({});
    waTest.multiBot.disable();
    notifQueueTest.setBotUnavailableRecheckDelayMs(5_000);
    reminderQueueTest.setBotUnavailableRecheckDelayMs(5_000);
    await closeNotificationQueue();
    await closeReminderQueue();
    await db.updateWhatsappBotStatus(DEFAULT_BOT_ID, 'active');
    await db.updateWhatsappBotStatus(BOT_B_ID, 'active');
  });

  afterAll(async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = previousRole;
    const prisma = getPrisma();
    for (const id of createdReminderIds) {
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of createdPhones) {
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
    await prisma.whatsappAuthState.deleteMany({ where: { sessionId: 'default' } });
    await who?.remove();
    await app.close();
  });

  test('shared workers start once, expire jobs offline, keep B running while A is disabled, and resume unexpired A work after reactivation without reviving paused/deleted reminders', async () => {
    const prisma = getPrisma();
    const phone = uniquePhone();
    createdPhones.push(phone);
    await db.upsertUser(phone, 'Pegawai Pause', 'user');
    await db.promoteUserToVerified(phone);

    const credsA = JSON.stringify({ registered: true, me: { id: '6280000000001:1@s.whatsapp.net' } });
    await waAuthRepo.waAuthSet('default', 'creds', credsA);

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: false });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_pause_b_${RUN}`, phone: `62844${String(RUN).slice(-8)}`, isReady: false });

    notifQueueTest.setBotUnavailableRecheckDelayMs(120);
    reminderQueueTest.setBotUnavailableRecheckDelayMs(120);

    // Clear any leftover BullMQ jobs enqueued by earlier integration tests in the shared Redis queue
    // before starting live workers in this test (avoid drain(true) which wipes BullMQ's marker key).
    for (const q of [getNotificationQueue(), getReminderQueue()]) {
      const leftover = await q.getJobs(['waiting', 'delayed', 'prioritized']);
      for (const job of leftover) {
        await job.remove().catch(() => {});
      }
    }

    // 1. Shared queue consumers start ONCE per worker process (idempotent on repeat calls).
    const wRem1 = startReminderWorker();
    const wRem2 = startReminderWorker();
    const wNotif1 = startNotificationWorker();
    const wNotif2 = startNotificationWorker();
    const wHook1 = startNotificationWebhookWorker();
    const wHook2 = startNotificationWebhookWorker();
    assert.equal(wRem1, wRem2);
    assert.equal(wNotif1, wNotif2);
    assert.equal(wHook1, wHook2);
    await Promise.all([wRem1.waitUntilReady(), wNotif1.waitUntilReady(), wHook1.waitUntilReady()]);

    // 2. Cold start with ALL bots offline: expired notification hits EXPIRED at deadline with zero connected bots!
    const offlineExpired = await db.createNotificationQueued({
      phone,
      message: 'Akan kedaluwarsa saat semua bot offline',
      botId: DEFAULT_BOT_ID,
    });
    await getNotificationQueue().add(
      'send',
      {
        notificationId: offlineExpired.id,
        phone,
        message: 'Akan kedaluwarsa saat semua bot offline',
        expiresAtMs: Date.now() + 250,
        botId: DEFAULT_BOT_ID,
      },
      { jobId: `offline-exp-${RUN}` },
    );

    await waitFor(async () => {
      const row = await db.getNotification(offlineExpired.id);
      return row?.status === 'EXPIRED' ? row : null;
    });
    assert.equal(waTest.multiBot.getSent().filter((s) => s.phone === phone).length, 0);

    // 3. Bring both bots online, then disable A via audited adminWrite Start route.
    waTest.multiBot.setReady(DEFAULT_BOT_ID, true);
    waTest.multiBot.setReady(BOT_B_ID, true);

    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      ...who.admin.write,
      payload: { enabled: false },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);
    assert.equal(disableRes.json().bot.enabled, false);
    assert.equal(disableRes.json().bot.adminState, 'disabled');
    assert.equal(disableRes.json().bot.connectionState, 'disabled');

    // Credentials are preserved, A's socket closed, B stays connected.
    assert.equal(await waAuthRepo.waAuthGet('default', 'creds'), credsA);
    assert.equal(waTest.multiBot.getBot(DEFAULT_BOT_ID)?.isReady, false);
    assert.equal(waTest.multiBot.getBot(BOT_B_ID)?.isReady, true);

    // Audit recorded.
    const disableAudit = await prisma.adminAuditLog.findFirst({
      where: { actorAdminId: who.admin.id, action: 'whatsapp_bot_disable', targetId: DEFAULT_BOT_ID },
    });
    assert.ok(disableAudit);

    // Stale/inbound events on disabled A are rejected.
    const inboundOnDisabled = await waTest.multiBot.emitIncoming(DEFAULT_BOT_ID, {
      from: phone,
      body: 'sudah',
    });
    assert.equal(inboundOnDisabled, false);

    // 4. Queue work for disabled A (unexpired) AND active B simultaneously:
    //    B delivers immediately while A holds via bounded delay with NO fallback to B!
    const heldNotifA = await db.createNotificationQueued({
      phone,
      message: 'Ditahan saat Bot A nonaktif',
      botId: DEFAULT_BOT_ID,
    });
    const activeNotifB = await db.createNotificationQueued({
      phone,
      message: 'Bot B tetap kirim',
      botId: BOT_B_ID,
    });

    await getNotificationQueue().add(
      'send',
      {
        notificationId: heldNotifA.id,
        phone,
        message: 'Ditahan saat Bot A nonaktif',
        expiresAtMs: Date.now() + 15_000,
        botId: DEFAULT_BOT_ID,
        priority: 'urgent',
      },
      { jobId: `held-a-${RUN}` },
    );
    await getNotificationQueue().add(
      'send',
      {
        notificationId: activeNotifB.id,
        phone,
        message: 'Bot B tetap kirim',
        expiresAtMs: Date.now() + 15_000,
        botId: BOT_B_ID,
        priority: 'urgent',
      },
      { jobId: `active-b-${RUN}` },
    );

    // B succeeds immediately while A stays QUEUED (not sent via B!).
    await waitFor(async () => {
      const row = await db.getNotification(activeNotifB.id);
      return row?.status === 'SENT' ? row : null;
    });
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).filter((s) => s.phone === phone).length, 1);
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).filter((s) => s.phone === phone).length, 0);
    assert.equal((await db.getNotification(heldNotifA.id))?.status, 'QUEUED');

    // 5. Scheduler skips schedules falling due for disabled A, and keeps paused/deleted reminders untouched.
    const dueOnDisabledId = `sched_disabled_a_${RUN}`;
    const pausedRemId = `sched_paused_a_${RUN}`;
    const deletedRemId = `sched_deleted_a_${RUN}`;
    createdReminderIds.push(dueOnDisabledId, pausedRemId, deletedRemId);
    await prisma.reminderDefinition.createMany({
      data: [
        { id: dueOnDisabledId, title: 'Due while A disabled', time: '09:15', days: [0, 1, 2, 3, 4, 5, 6], messageTemplate: 'Halo', botId: DEFAULT_BOT_ID, isActive: true },
        { id: pausedRemId, title: 'Independently paused', time: '09:15', days: [0, 1, 2, 3, 4, 5, 6], messageTemplate: 'Halo', botId: DEFAULT_BOT_ID, isActive: false },
        { id: deletedRemId, title: 'Deleted', time: '09:15', days: [0, 1, 2, 3, 4, 5, 6], messageTemplate: 'Halo', botId: DEFAULT_BOT_ID, isActive: false, deletedAt: new Date() },
      ],
    });
    configureTime({ simTime: `${getCurrentDate()} 09:15` });
    await schedulerTest.dispatchRemindersForMinute('09:15');
    const deliveriesDuringPause = await prisma.reminderDelivery.findMany({
      where: { reminderId: dueOnDisabledId },
    });
    assert.equal(deliveriesDuringPause.length, 0, 'schedules falling due during disable must be skipped');

    // 6. Reactivate A via adminWrite Start route and reconnect A -> unexpired held work drains on A!
    const enableRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      ...who.admin.write,
      payload: { enabled: true },
    });
    assert.equal(enableRes.statusCode, 200, enableRes.body);
    assert.equal(enableRes.json().bot.enabled, true);
    waTest.multiBot.setReady(DEFAULT_BOT_ID, true);

    await waitFor(async () => {
      const row = await db.getNotification(heldNotifA.id);
      return row?.status === 'SENT' ? row : null;
    });
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).filter((s) => s.phone === phone).length, 1);

    // Independently paused and deleted reminders were NEVER revived.
    assert.equal((await prisma.reminderDefinition.findUnique({ where: { id: pausedRemId } }))?.isActive, false);
    assert.ok((await prisma.reminderDefinition.findUnique({ where: { id: deletedRemId } }))?.deletedAt);
  });

  test('split-mode disable notifies the worker disconnect endpoint behind HEALTH_TOKEN', async () => {
    (env as { REMINDER_ROLE: string }).REMINDER_ROLE = 'web';
    const originalFetch = globalThis.fetch;
    const workerCalls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      workerCalls.push({ url, method });
      if (url.includes(`/wa/bots/${BOT_B_ID}/disconnect`) && method === 'POST') {
        return new Response(JSON.stringify({ ok: true, botId: BOT_B_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes(`/wa/status?botId=${BOT_B_ID}`)) {
        return new Response(JSON.stringify({ botId: BOT_B_ID, state: 'connecting', isReady: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/wa/bots/${BOT_B_ID}`,
        ...who.admin.write,
        payload: { enabled: false },
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().bot.adminState, 'disabled');
      assert.ok(
        workerCalls.some((c) => c.method === 'POST' && c.url.includes(`/wa/bots/${BOT_B_ID}/disconnect`)),
        'split mode must notify worker to close the disabled bot session',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
