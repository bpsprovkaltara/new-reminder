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
import { configure } from '../../src/config/time';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import {
  closeReminderQueue,
  getReminderQueue,
  _test as reminderQueueTest,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_org_b_${RUN}`;
const BOT_B_PHONE = `62861${String(RUN).slice(-8)}`;
const BOT_OFF_ID = `bot_org_off_${RUN}`;

describe('#124 choose and test the sender of an organizational reminder (integration)', () => {
  let app: WebApp;
  let who: Credentials;
  const createdReminderIds: string[] = [];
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
        name: 'Bot Organisasi B',
        sessionId: `session_org_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });
    await prisma.whatsappBot.upsert({
      where: { id: BOT_OFF_ID },
      create: {
        id: BOT_OFF_ID,
        name: 'Bot Off',
        sessionId: `session_org_off_${RUN}`,
        phone: `62862${String(RUN).slice(-8)}`,
        status: 'disabled',
        pairedAt: new Date(),
      },
      update: { status: 'disabled' },
    });
  });

  afterEach(async () => {
    configure({});
    waTest.multiBot.disable();
    for (const id of queuedJobIds.splice(0)) {
      const job = await getReminderQueue().getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    await closeReminderQueue();
  });

  afterAll(async () => {
    configure({});
    const prisma = getPrisma();
    for (const id of createdReminderIds) {
      await prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } });
      await prisma.autoResendState.deleteMany({ where: { reminderId: id } });
      await prisma.reminderCompletion.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.reminderParticipant.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of createdPhones) {
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: { in: [BOT_B_ID, BOT_OFF_ID] } } });
    await who?.remove();
    await app.close();
  });

  test('enforces admin-only bot assignment, preserves sender on key upsert/partial edit, gates verification on B for scheduled & test sends, and prevents test sender override', async () => {
    const prisma = getPrisma();
    const empAOnly = uniquePhone();
    const empBoth = uniquePhone();
    createdPhones.push(empAOnly, empBoth);

    await prisma.user.createMany({
      data: [
        { phone: empAOnly, name: 'Emp A Only', role: 'admin', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: empBoth, name: 'Emp Both', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await db.promoteUserToVerified(empAOnly, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(empBoth, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(empBoth, BOT_B_ID);

    const remId = `org_sender_${RUN}`;
    createdReminderIds.push(remId);

    // 1. Write API key CANNOT assign botId on create or upsert!
    assertApiError(
      await app.inject({
        method: 'POST',
        url: '/api/v1/reminders',
        headers: who.key.write,
        payload: {
          id: remId,
          title: 'Rapat Bulanan',
          time: '10:30',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Halo {name}',
          target: 'custom',
          botId: BOT_B_ID,
        },
      }),
      403,
      'forbidden',
    );

    // 2. Admin cannot assign disabled or unknown bot.
    assertApiError(
      await app.inject({
        method: 'POST',
        url: '/api/v1/reminders',
        ...who.admin.write,
        payload: {
          id: remId,
          title: 'Rapat Bulanan',
          time: '10:30',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Halo {name}',
          target: 'custom',
          botId: BOT_OFF_ID,
        },
      }),
      409,
      'bot_disabled',
    );
    assertApiError(
      await app.inject({
        method: 'POST',
        url: '/api/v1/reminders',
        ...who.admin.write,
        payload: {
          id: remId,
          title: 'Rapat Bulanan',
          time: '10:30',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Halo {name}',
          target: 'custom',
          botId: `bot_missing_${RUN}`,
        },
      }),
      404,
      'bot_not_found',
    );

    // 3. Admin creates reminder assigned to Bot B -> audited and exposed on list, detail, and /schedule/today!
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      ...who.admin.write,
      payload: {
        id: remId,
        title: 'Rapat Bulanan',
        time: '10:30',
        days: [0, 1, 2, 3, 4, 5, 6],
        messageTemplate: 'Halo {name}, rapat {title}.',
        target: 'custom',
        maxFollowups: 1,
        respectHolidays: false,
        respectWorkingDays: false,
        botId: BOT_B_ID,
      },
    });
    assert.equal(createRes.statusCode, 200, createRes.body);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/reminders/${remId}`,
      headers: who.key.read,
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().reminder.botId, BOT_B_ID);
    assert.equal(detail.json().reminder.botName, 'Bot Organisasi B');

    const today = await app.inject({
      method: 'GET',
      url: '/api/v1/schedule/today',
      headers: who.key.read,
    });
    const foundToday = today.json().reminders.find((r: { id: string }) => r.id === remId);
    assert.equal(foundToday?.botId, BOT_B_ID);
    assert.equal(foundToday?.botName, 'Bot Organisasi B');

    // 4. Write API key upsert WITHOUT botId preserves BOT_B_ID, and PATCH WITH botId is rejected (403)!
    const keyUpsert = await app.inject({
      method: 'POST',
      url: '/api/v1/reminders',
      headers: who.key.write,
      payload: {
        id: remId,
        title: 'Rapat Bulanan Revisi',
        time: '10:30',
        days: [0, 1, 2, 3, 4, 5, 6],
        messageTemplate: 'Halo {name}, rapat {title}.',
        target: 'custom',
        maxFollowups: 1,
        respectHolidays: false,
        respectWorkingDays: false,
      },
    });
    assert.equal(keyUpsert.statusCode, 200, keyUpsert.body);
    assert.equal((await db.getReminderDefinitionById(remId))?.botId, BOT_B_ID, 'upsert without botId must preserve BOT_B_ID');

    assertApiError(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/reminders/${remId}`,
        headers: who.key.write,
        payload: { botId: DEFAULT_BOT_ID },
      }),
      403,
      'forbidden',
    );

    // Add both participants (empAOnly is verified on A only; empBoth is verified on A and B).
    await prisma.reminderParticipant.createMany({
      data: [
        { reminderId: remId, phone: empAOnly },
        { reminderId: remId, phone: empBoth },
      ],
    });

    // 5. Start test route & #test on A: empAOnly (verified only on A) is rejected with activation prompt!
    const testColdRes = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${remId}/test`,
      ...who.admin.write,
      // Attempt to override botId in body -> must be ignored; reminder's assigned bot B is used!
      payload: { phone: empAOnly, botId: DEFAULT_BOT_ID },
    });
    assert.equal(testColdRes.statusCode, 409);
    assert.equal(testColdRes.json().error, 'recipient_unverified_for_bot');
    assert.equal(testColdRes.json().botId, BOT_B_ID);
    assert.ok(String(testColdRes.json().activationLink).includes(BOT_B_PHONE));

    const waTestRepliesCold: string[] = [];
    await handleMessage({
      from: `${empAOnly}@s.whatsapp.net`,
      body: `#test ${remId}`,
      botId: DEFAULT_BOT_ID,
      reply: async (t) => { waTestRepliesCold.push(t); return null; },
    });
    assert.ok(waTestRepliesCold.some((r) => r.includes('Bot Organisasi B') && r.includes(BOT_B_PHONE)));

    // 6. Repeatable ad-hoc test for empBoth sends via Bot B (ignoring body override), starts NO follow-ups, preserves scheduled eligibility!
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_org_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    const testOk1 = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${remId}/test`,
      ...who.admin.write,
      payload: { phone: empBoth, botId: DEFAULT_BOT_ID },
    });
    assert.equal(testOk1.statusCode, 200, testOk1.body);
    const testOk2 = await app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${remId}/test`,
      ...who.admin.write,
      payload: { phone: empBoth },
    });
    assert.equal(testOk2.statusCode, 200, 'ad-hoc test must stay repeatable');

    const adhocJobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'initial' && j.data.reminderId === remId && j.data.adhoc === true,
    );
    assert.equal(adhocJobs.length, 2);
    for (const job of adhocJobs) {
      if (job.id) queuedJobIds.push(job.id);
      assert.equal(job.data.botId, BOT_B_ID);
      await reminderQueueTest.processReminderJob(job as unknown as Job<ReminderJobPayload>);
      await job.remove();
    }
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 2);
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 0);
    assert.equal(await prisma.autoResendState.count({ where: { reminderId: remId } }), 0, 'ad-hoc test must start zero follow-ups');

    // 7. Scheduled run at 10:30 delivers ONLY to empBoth (verified on B) via B, skipping empAOnly!
    configure({ date: '2026-12-31', time: '10:30' });
    await schedulerTest.dispatchRemindersForMinute('10:30');
    const schedJobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'initial' && j.data.reminderId === remId && j.data.date === '2026-12-31',
    );
    assert.equal(schedJobs.length, 1, 'only empBoth (verified on B) should be scheduled');
    assert.equal(schedJobs[0]!.data.phone, empBoth);
    assert.equal(schedJobs[0]!.data.botId, BOT_B_ID);
    if (schedJobs[0]!.id) queuedJobIds.push(schedJobs[0]!.id);
    await schedJobs[0]!.remove();

    // 8. Missing stored botId on a reminder never falls back to primary during schedule or test!
    await prisma.reminderDefinition.update({ where: { id: remId }, data: { botId: null } });
    assertApiError(
      await app.inject({
        method: 'POST',
        url: `/api/v1/reminders/${remId}/test`,
        ...who.admin.write,
        payload: { phone: empBoth },
      }),
      409,
      'sender_unmatched',
    );
    configure({ date: '2027-01-01', time: '10:30' });
    await schedulerTest.dispatchRemindersForMinute('10:30');
    const unmatchedJobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'initial' && j.data.reminderId === remId && j.data.date === '2027-01-01',
    );
    assert.equal(unmatchedJobs.length, 0, 'missing stored botId must never fall back to primary');
  });
});
