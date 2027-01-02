import { describe, test, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import { buildWebApp, type WebApp } from './support/web-app';
import * as db from '../../src/db/database';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import {
  PRIORITY_NORMAL,
  PRIORITY_URGENT,
  WAVE_WINDOW_MS,
  allocateWaveSlot,
  clearWavePoolCounters,
  deterministicDailyShuffle,
} from '../../src/infra/wave-pool';
import {
  closeNotificationQueue,
  enqueueBroadcast,
  enqueueNotification,
  getNotificationQueue,
  _test as notifyQueueTest,
} from '../../src/queues/notification-queue';
import {
  closeReminderQueue,
  enqueueInitialReminder,
  getReminderQueue,
  _test as reminderQueueTest,
} from '../../src/queues/reminder-queue';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { _test as waTest } from '../../src/modules/whatsapp';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';
import { COOKIE_ACCESS, COOKIE_CSRF, signAccess } from '../../src/web/auth';

const RUN = Date.now();
const ADMIN_ID = `wave-admin-${RUN}`;
const CSRF = `csrf-wave-${RUN}`;
const ADMIN_PHONE = '628129990001';

describe('Wave pool, priority lanes, blast policy, and queue observability (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'wave@test' } });
    await db.connect();
    waTest.setIsReady(true);
    app = await buildWebApp();
    await db.upsertUser(ADMIN_PHONE, 'Admin Wave', 'admin');
    await db.promoteUserToVerified(ADMIN_PHONE);
  });

  beforeEach(async () => {
    await clearWavePoolCounters();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.' } } });
    operationalSettings.invalidateLocal();
    await clearWavePoolCounters();
    await getNotificationQueue().obliterate({ force: true }).catch(() => undefined);
    await getReminderQueue().obliterate({ force: true }).catch(() => undefined);
    waTest.setSendMessageOverride(null);
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getNotificationQueue().obliterate({ force: true }).catch(() => undefined);
    await getReminderQueue().obliterate({ force: true }).catch(() => undefined);
    await closeNotificationQueue();
    await closeReminderQueue();
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  const adminCookies = () => ({
    [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'wave@test'),
    [COOKIE_CSRF]: CSRF,
  });

  test('Redis wave allocator partitions 45 normal jobs into 5-minute waves of 20/20/5', async () => {
    const alignedNow = Math.floor(Date.now() / WAVE_WINDOW_MS) * WAVE_WINDOW_MS;
    const slots = [];
    for (let i = 0; i < 45; i += 1) {
      slots.push(
        await allocateWaveSlot({
          priority: 'normal',
          waveCapacity: 20,
          nowMs: alignedNow,
          random: () => 0.5,
        }),
      );
    }

    const wave0 = slots.filter((s) => s.waveIndex === 0);
    const wave1 = slots.filter((s) => s.waveIndex === 1);
    const wave2 = slots.filter((s) => s.waveIndex === 2);

    assert.equal(wave0.length, 20);
    assert.equal(wave1.length, 20);
    assert.equal(wave2.length, 5);
    assert.ok(wave0.every((s) => s.delayMs >= 0 && s.delayMs < WAVE_WINDOW_MS));
    assert.ok(wave1.every((s) => s.delayMs >= WAVE_WINDOW_MS && s.delayMs < WAVE_WINDOW_MS * 2));
    assert.ok(wave2.every((s) => s.delayMs >= WAVE_WINDOW_MS * 2 && s.delayMs < WAVE_WINDOW_MS * 3));
  });

  test('POST /api/v1/notifications routes urgent to fast lane (0 delay) and normal to wave pool', async () => {
    const phone = '628129990010';
    await db.upsertUser(phone, 'Pegawai Fast', 'user');
    await operationalSettings.update({ 'antiBan.waveCapacity': 1 });

    // Fill wave 0 with one normal notification so the next normal job lands in wave 1 (delayed)
    const n0 = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { phone, message: 'normal wave 0', priority: 'normal' },
    });
    assert.equal(n0.statusCode, 200, n0.body);

    const n1 = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { phone, message: 'normal wave 1', priority: 'normal' },
    });
    assert.equal(n1.statusCode, 200, n1.body);

    const urgentRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { phone, message: 'urgent alert', priority: 'urgent' },
    });
    assert.equal(urgentRes.statusCode, 200, urgentRes.body);

    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: { phone, message: 'bad', priority: 'super_fast' },
    });
    assert.equal(invalidRes.statusCode, 400);
    assert.equal(invalidRes.json().error, 'invalid_priority');

    const q = getNotificationQueue();
    const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
    const urgentJob = jobs.find((j) => j.data.notificationId === urgentRes.json().notification.id);
    const wave1Job = jobs.find((j) => j.data.notificationId === n1.json().notification.id);

    assert.ok(urgentJob, 'urgent job should be enqueued');
    assert.equal(urgentJob.opts.delay ?? 0, 0);
    assert.equal(urgentJob.opts.priority, PRIORITY_URGENT);
    assert.equal(urgentJob.data.priority, 'urgent');

    assert.ok(wave1Job, 'wave 1 normal job should be enqueued');
    assert.ok((wave1Job.opts.delay ?? 0) > 0, 'wave 1 job should have positive delay');
    assert.equal(wave1Job.opts.priority, PRIORITY_NORMAL);
    assert.equal(wave1Job.data.waveIndex, 1);
    assert.ok(
      wave1Job.data.expiresAtMs > (wave1Job.data.scheduledReleaseAtMs ?? 0),
      'expiresAtMs must be wave-relative (scheduledReleaseAtMs + slaMs)',
    );
  });

  test('wave-relative SLA keeps Wave 2 reminder & notification jobs valid until scheduledReleaseAtMs + slaMs', async () => {
    const phone = '628129990020';
    await db.upsertUser(phone, 'Wave SLA User', 'user');
    await operationalSettings.update({ 'antiBan.waveCapacity': 1 });

    // Consume wave 0 and wave 1
    await allocateWaveSlot({ priority: 'normal', waveCapacity: 1 });
    await allocateWaveSlot({ priority: 'normal', waveCapacity: 1 });

    // Enqueue a wave 2 reminder initial job
    await enqueueInitialReminder({
      phone,
      reminderId: 'absen_pagi',
      name: 'Wave SLA User',
      maxFollowups: 1,
      date: '2026-12-20',
    });

    const remJobs = await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized']);
    const remJob = remJobs.find((j) => j.data.kind === 'initial' && j.data.phone === phone);
    assert.ok(remJob, 'reminder job should be enqueued');
    assert.equal(remJob.data.kind, 'initial');
    if (remJob.data.kind === 'initial') {
      assert.equal(remJob.data.waveIndex, 2);
      const scheduled = remJob.data.scheduledReleaseAtMs ?? 0;
      assert.ok(scheduled > Date.now() + WAVE_WINDOW_MS, 'wave 2 release is > 5 min in the future');
      assert.equal(remJob.data.expiresAtMs - scheduled, 15 * 60 * 1000);
    }
  });

  test('#broadcast uses live operationalSettings cap & skipColdContacts and enqueues 1:1 wave-pooled notifications', async () => {
    // Isolate active users for this test so earlier cold users do not consume the cap.
    await getPrisma().user.deleteMany({ where: { phone: { not: ADMIN_PHONE } } });

    const warm1 = '628129990031';
    const warm2 = '628129990032';
    const cold1 = '628129990033';
    await db.upsertUser(warm1, 'Warm One', 'user');
    await db.upsertUser(warm2, 'Warm Two', 'user');
    await db.upsertUser(cold1, 'Cold One', 'user');
    await db.promoteUserToVerified(ADMIN_PHONE);
    await db.promoteUserToVerified(warm1);
    await db.promoteUserToVerified(warm2);
    // Mark warm1 and warm2 as having prior interaction
    await getPrisma().reminderCompletion.create({
      data: { phone: warm1, reminderId: 'absen_pagi', date: '2026-12-19', confirmedAt: '07:30', method: 'reply' },
    });
    await getPrisma().reminderCompletion.create({
      data: { phone: warm2, reminderId: 'absen_pagi', date: '2026-12-19', confirmedAt: '07:30', method: 'reply' },
    });

    await operationalSettings.update({
      'antiBan.blastMaxRecipients': 10,
      'antiBan.blastSkipColdContacts': true,
      'antiBan.waveCapacity': 1,
    });

    const replies: string[] = [];
    const fakeMsg: IncomingMessage = {
      id: 'bc-1',
      from: `${ADMIN_PHONE}@s.whatsapp.net`,
      body: '#broadcast Pengumuman penting',
      type: 'text',
      selectedButtonId: null,
      selectedRowId: null,
      raw: {} as IncomingMessage['raw'],
      getContact: async () => ({ number: ADMIN_PHONE, id: { user: ADMIN_PHONE } }),
      reply: async (text: string) => {
        replies.push(text);
        return null;
      },
    };

    await handleMessage(fakeMsg);
    assert.ok(replies.length > 0, 'admin should receive broadcast preview');
    assert.match(replies[0]!, /Pratinjau Broadcast/);

    const confirmReplies: string[] = [];
    await handleMessage({
      ...fakeMsg,
      id: 'bc-2',
      body: 'KIRIM',
      reply: async (text: string) => {
        confirmReplies.push(text);
        return null;
      },
    });
    assert.ok(confirmReplies.length > 0, 'admin should receive broadcast confirmation');
    assert.match(confirmReplies[0]!, /Broadcast diantrikan/);
    assert.match(confirmReplies[0]!, /Dilewati \(kontak dingin\): \*1\*/);

    const jobs = await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized']);
    assert.equal(jobs.length, 2, 'only the 2 warm contacts should be enqueued');
    for (const job of jobs) {
      assert.equal(job.data.phone.includes('@broadcast'), false, 'must never use @broadcast');
      assert.equal(job.data.priority, 'normal');
      assert.equal(job.opts.priority, PRIORITY_NORMAL);
    }
    assert.equal(jobs.some((j) => j.data.phone === cold1), false, 'cold contact must be skipped');
  });

  test('queue observability (/api/v1/ops/queues and /api/v1/overview) accurately reports delayed wave jobs', async () => {
    const phone = '628129990040';
    await db.upsertUser(phone, 'Obs User', 'user');
    await operationalSettings.update({ 'antiBan.waveCapacity': 1 });

    // Put 2 jobs in notification queue and 2 in reminder queue so wave 1 jobs are delayed
    const n1 = await db.createNotificationQueued({ phone, message: 'obs 1', idempotencyKey: `obs-1-${RUN}` });
    const n2 = await db.createNotificationQueued({ phone, message: 'obs 2', idempotencyKey: `obs-2-${RUN}` });
    await enqueueNotification({ notificationId: n1.id, phone, message: 'obs 1', priority: 'normal' });
    await enqueueNotification({ notificationId: n2.id, phone, message: 'obs 2', priority: 'normal' });

    await enqueueInitialReminder({
      phone,
      reminderId: 'absen_pagi',
      name: 'Obs User',
      maxFollowups: 1,
      date: '2026-12-20',
    });

    const queuesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/queues',
      cookies: adminCookies(),
    });
    assert.equal(queuesRes.statusCode, 200, queuesRes.body);
    const queuesBody = queuesRes.json() as {
      queues: {
        reminderOutbound: { status: string; delayed: number };
        notificationOutbound: { status: string; delayed: number };
      };
    };
    assert.equal(queuesBody.queues.notificationOutbound.status, 'ok');
    assert.ok(queuesBody.queues.notificationOutbound.delayed >= 1, 'delayed wave notifications must be reported');
    assert.equal(queuesBody.queues.reminderOutbound.status, 'ok');
    assert.ok(queuesBody.queues.reminderOutbound.delayed >= 1, 'delayed wave reminders must be reported');

    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/v1/overview',
      cookies: adminCookies(),
    });
    assert.equal(overviewRes.statusCode, 200, overviewRes.body);
    const overviewBody = overviewRes.json() as {
      ops: { outboundQueueDepth: number; queueCounts: { delayed: number } };
    };
    assert.ok(overviewBody.ops.queueCounts.delayed >= 1);
    assert.ok(overviewBody.ops.outboundQueueDepth >= 1);
  });

  test('enqueueBroadcast and deterministicDailyShuffle smoke', async () => {
    const phones = ['628129990051', '628129990052'];
    for (const p of phones) await db.upsertUser(p, `User ${p}`, 'user');
    const shuffled = deterministicDailyShuffle(phones, {
      date: '2026-12-20',
      reminderId: 'absen_pagi',
      getPhone: (p) => p,
    });
    assert.equal(shuffled.length, 2);

    const res = await enqueueBroadcast({ phones, message: 'Test blast wave' });
    assert.equal(res.enqueued, 2);
    assert.equal(notifyQueueTest.processNotificationJob !== undefined, true);
    assert.equal(reminderQueueTest.processReminderJob !== undefined, true);
  });
});
