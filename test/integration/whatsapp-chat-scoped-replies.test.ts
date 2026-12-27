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

import { uniquePhone } from './support/real-deps';
import { configure } from '../../src/config/time';
import { getPrisma } from '../../src/infra/prisma';
import { getRedisConnection, REDIS_KEY_PREFIX } from '../../src/infra/redis';
import * as db from '../../src/db/database';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import {
  dispatchDueFollowups,
  dispatchInitial,
  stopFollowups,
} from '../../src/modules/reminder-delivery';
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
const BOT_B_ID = `bot_chat_b_${RUN}`;
const BOT_B_PHONE = `62851${String(RUN).slice(-8)}`;
const REM_SWITCH = `rem_chat_switch_${RUN}`;
const REM_A_ANY = `rem_chat_a_any_${RUN}`;
const REM_A_KW = `rem_chat_a_kw_${RUN}`;
const REM_A_ONEWAY = `rem_chat_a_oneway_${RUN}`;
const REM_B_ANY = `rem_chat_b_any_${RUN}`;
const REM_B_QUOTE = `rem_chat_b_quote_${RUN}`;

describe('#123 keep reminder replies and follow-ups in their original chat (integration)', () => {
  const createdPhones: string[] = [];
  const createdReminderIds = [
    REM_SWITCH,
    REM_A_ANY,
    REM_A_KW,
    REM_A_ONEWAY,
    REM_B_ANY,
    REM_B_QUOTE,
  ];
  const queuedJobIds: string[] = [];

  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Chat B',
        sessionId: `session_chat_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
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
    for (const phone of createdPhones) {
      await prisma.pendingReminderContext.deleteMany({ where: { phone } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.reminderDefinition.deleteMany({ where: { id: { in: createdReminderIds } } });
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
  });

  test('mid-dispatch switch A->B + restart keeps current occurrence & follow-ups on A, no duplicate initial, next day uses B', async () => {
    const prisma = getPrisma();
    const emp1 = uniquePhone();
    const emp2 = uniquePhone();
    createdPhones.push(emp1, emp2);

    await prisma.user.createMany({
      data: [
        { phone: emp1, name: 'Emp Satu', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: emp2, name: 'Emp Dua', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await db.promoteUserToVerified(emp1, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(emp2, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(emp1, BOT_B_ID);
    await db.promoteUserToVerified(emp2, BOT_B_ID);

    await prisma.reminderDefinition.create({
      data: {
        id: REM_SWITCH,
        scope: 'organization',
        title: 'Pengingat Switch',
        time: '09:15',
        scheduleType: 'weekly',
        days: [1, 2, 3, 4, 5, 6, 0],
        messageTemplate: 'Halo {name}, konfirmasi {title}.',
        target: 'custom',
        maxFollowups: 2,
        followupStrategy: 'periodic',
        followupIntervalMinutes: 5,
        ackMode: 'any_reply',
        respectHolidays: false,
        respectWorkingDays: false,
        isActive: true,
        botId: DEFAULT_BOT_ID,
      },
    });
    await prisma.reminderParticipant.createMany({
      data: [
        { reminderId: REM_SWITCH, phone: emp1 },
        { reminderId: REM_SWITCH, phone: emp2 },
      ],
    });

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_chat_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    // Day 1 occurrence at 09:15 -> scheduler resolves Bot A once for both recipients.
    configure({ date: '2026-12-28', time: '09:15' });
    await schedulerTest.dispatchRemindersForMinute('09:15');

    // Switch reminder definition from A -> B mid-dispatch and simulate restart (close queue client).
    await prisma.reminderDefinition.update({
      where: { id: REM_SWITCH },
      data: { botId: BOT_B_ID },
    });
    await closeReminderQueue();

    // Re-running scheduler at same minute after sender change must NOT duplicate Day 1 initial delivery!
    await schedulerTest.dispatchRemindersForMinute('09:15');

    const day1Jobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'initial' && j.data.reminderId === REM_SWITCH && j.data.date === '2026-12-28',
    );
    assert.equal(day1Jobs.length, 2, 'must have exactly 2 Day 1 initial jobs (no duplicate after sender change)');

    for (const job of day1Jobs) {
      if (job.id) queuedJobIds.push(job.id);
      await reminderQueueTest.processReminderJob(job as unknown as Job<ReminderJobPayload>);
      await job.remove();
    }
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 2, 'both Day 1 initials must stay on A');
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 0);

    // Advance 10 minutes -> Day 1 follow-ups still go through A despite definition now pointing to B!
    configure({ date: '2026-12-28', time: '09:25' });
    await dispatchDueFollowups('2026-12-28T09:25:00+08:00');
    const followupJobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'followup' && j.data.reminderId === REM_SWITCH && j.data.date === '2026-12-28',
    );
    assert.equal(followupJobs.length, 2);
    for (const job of followupJobs) {
      if (job.id) queuedJobIds.push(job.id);
      await reminderQueueTest.processReminderJob(job as unknown as Job<ReminderJobPayload>);
      await job.remove();
    }
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 4, 'Day 1 follow-ups must stay on A');
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 0);

    // Day 2 occurrence at 09:15 -> uses B once per recipient!
    configure({ date: '2026-12-29', time: '09:15' });
    await schedulerTest.dispatchRemindersForMinute('09:15');
    const day2Jobs = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.data.kind === 'initial' && j.data.reminderId === REM_SWITCH && j.data.date === '2026-12-29',
    );
    assert.equal(day2Jobs.length, 2);
    for (const job of day2Jobs) {
      if (job.id) queuedJobIds.push(job.id);
      await reminderQueueTest.processReminderJob(job as unknown as Job<ReminderJobPayload>);
      await job.remove();
    }
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 2, 'Day 2 occurrence must use B');

    // Soft-deleting reminder stops follow-ups while retaining delivery sender history.
    await stopFollowups('reminder_deleted', { reminderId: REM_SWITCH });
    const history = await prisma.reminderDelivery.findMany({ where: { reminderId: REM_SWITCH } });
    assert.ok(history.some((d) => d.date === '2026-12-28' && d.botId === DEFAULT_BOT_ID));
    assert.ok(history.some((d) => d.date === '2026-12-29' && d.botId === BOT_B_ID));
  });

  test('simultaneous pending reminders on A and B isolate plain replies, quotes, keyword mismatch, and one-way policies per chat', async () => {
    const prisma = getPrisma();
    const emp = uniquePhone();
    createdPhones.push(emp);
    await prisma.user.create({
      data: { phone: emp, name: 'Emp MultiChat', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
    });
    await db.promoteUserToVerified(emp, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(emp, BOT_B_ID);

    await prisma.reminderDefinition.createMany({
      data: [
        {
          id: REM_A_ANY,
          scope: 'organization',
          title: 'Absen Pagi A',
          time: '08:00',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Absen A',
          ackMode: 'any_reply',
          maxFollowups: 1,
          botId: DEFAULT_BOT_ID,
        },
        {
          id: REM_A_KW,
          scope: 'organization',
          title: 'Laporan Keyword A',
          time: '08:05',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Kirim KATAKUNCI',
          ackMode: 'keyword',
          ackKeywords: ['SIAP'],
          maxFollowups: 1,
          botId: DEFAULT_BOT_ID,
        },
        {
          id: REM_A_ONEWAY,
          scope: 'organization',
          title: 'Info Satu Arah A',
          time: '08:06',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Pengumuman satu arah',
          ackMode: 'none',
          maxFollowups: 0,
          botId: DEFAULT_BOT_ID,
        },
        {
          id: REM_B_ANY,
          scope: 'organization',
          title: 'Agenda B Pertama',
          time: '08:10',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Agenda B1',
          ackMode: 'any_reply',
          maxFollowups: 1,
          botId: BOT_B_ID,
        },
        {
          id: REM_B_QUOTE,
          scope: 'organization',
          title: 'Agenda B Kedua',
          time: '08:12',
          days: [1, 2, 3, 4, 5],
          messageTemplate: 'Agenda B2',
          ackMode: 'any_reply',
          maxFollowups: 1,
          botId: BOT_B_ID,
        },
      ],
    });

    const date = '2026-12-30';
    configure({ date, time: '08:15' });
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_chat_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    // Deliver reminders in order: A_ANY -> A_ONEWAY -> B_ANY -> B_QUOTE -> A_KW (newest on A).
    for (const [remId, botId] of [
      [REM_A_ANY, DEFAULT_BOT_ID],
      [REM_A_ONEWAY, DEFAULT_BOT_ID],
      [REM_B_ANY, BOT_B_ID],
      [REM_B_QUOTE, BOT_B_ID],
      [REM_A_KW, DEFAULT_BOT_ID],
    ] as const) {
      const deliveryId = await dispatchInitial({
        mode: 'scheduled',
        phone: emp,
        reminderId: remId,
        name: 'Emp MultiChat',
        maxFollowups: 1,
        date,
        slotTime: '08:15',
        botId,
      });
      assert.ok(deliveryId);
      const job = (await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized'])).find(
        (j) => j.data.kind === 'initial' && j.data.deliveryId === deliveryId,
      );
      assert.ok(job);
      if (job.id) queuedJobIds.push(job.id);
      await getRedisConnection().del(`${REDIS_KEY_PREFIX}reminder:outbound:last:${Buffer.from(emp, 'utf8').toString('base64url')}`);
      await reminderQueueTest.processReminderJob(job as unknown as Job<ReminderJobPayload>);
      await job.remove();
    }

    const deliveryAOneWay = await prisma.reminderDelivery.findFirst({ where: { phone: emp, date, reminderId: REM_A_ONEWAY } });
    const deliveryBAny = await prisma.reminderDelivery.findFirst({ where: { phone: emp, date, reminderId: REM_B_ANY } });
    const deliveryAAny = await prisma.reminderDelivery.findFirst({ where: { phone: emp, date, reminderId: REM_A_ANY } });
    assert.ok(deliveryAOneWay?.waMessageId);
    assert.ok(deliveryBAny?.waMessageId);
    assert.ok(deliveryAAny?.waMessageId);

    // 1. Quoting one-way reminder on A must NOT confirm any other reminder on A or B!
    const replies1: string[] = [];
    await handleMessage({
      from: `${emp}@s.whatsapp.net`,
      body: 'ok',
      botId: DEFAULT_BOT_ID,
      quotedMessageId: deliveryAOneWay.waMessageId,
      reply: async (t) => { replies1.push(t); return null; },
    });
    assert.equal(await db.getReminderCompletion(emp, REM_A_ANY, date), null);
    assert.equal(await db.getReminderCompletion(emp, REM_A_KW, date), null);
    assert.equal(await db.getReminderCompletion(emp, REM_B_ANY, date), null);

    // 2. Keyword mismatch on A (quoting REM_A_KW or plain mismatch) hints in A and NEVER touches B!
    const replies2: string[] = [];
    const deliveryAKw = await prisma.reminderDelivery.findFirst({ where: { phone: emp, date, reminderId: REM_A_KW } });
    await handleMessage({
      from: `${emp}@s.whatsapp.net`,
      body: 'halo saja',
      botId: DEFAULT_BOT_ID,
      quotedMessageId: deliveryAKw?.waMessageId ?? undefined,
      reply: async (t) => { replies2.push(t); return null; },
    });
    assert.ok(replies2.some((r) => r.includes('SIAP')));
    assert.equal(await db.getReminderCompletion(emp, REM_A_KW, date), null);
    assert.equal(await db.getReminderCompletion(emp, REM_B_ANY, date), null);
    assert.equal(await db.getReminderCompletion(emp, REM_B_QUOTE, date), null);

    // 3. Plain reply 'ok' in A confirms earlier A_ANY (since A_KW requires keyword 'SIAP')
    //    even though B_ANY & B_QUOTE arrived newer on B! Stops ONLY A_ANY follow-up!
    const replies3: string[] = [];
    await handleMessage({
      from: `${emp}@s.whatsapp.net`,
      body: 'ok',
      botId: DEFAULT_BOT_ID,
      reply: async (t) => { replies3.push(t); return null; },
    });
    assert.ok(await db.getReminderCompletion(emp, REM_A_ANY, date), 'A_ANY should be confirmed in chat A');
    assert.equal(await db.getReminderCompletion(emp, REM_B_ANY, date), null, 'B_ANY must remain unconfirmed');
    assert.equal(await db.getReminderCompletion(emp, REM_B_QUOTE, date), null, 'B_QUOTE must remain unconfirmed');
    assert.equal(
      await prisma.autoResendState.findUnique({ where: { phone_date_reminderId: { phone: emp, date, reminderId: REM_A_ANY } } }),
      null,
      'A_ANY follow-up stopped',
    );
    assert.ok(
      await prisma.autoResendState.findUnique({ where: { phone_date_reminderId: { phone: emp, date, reminderId: REM_B_ANY } } }),
      'B_ANY follow-up still active',
    );

    // 4. Quoting B_ANY in chat B confirms B_ANY specifically (not newer B_QUOTE), leaving B_QUOTE pending.
    const replies4: string[] = [];
    await handleMessage({
      from: `${emp}@s.whatsapp.net`,
      body: 'sudah',
      botId: BOT_B_ID,
      quotedMessageId: deliveryBAny.waMessageId,
      reply: async (t) => { replies4.push(t); return null; },
    });
    assert.ok(await db.getReminderCompletion(emp, REM_B_ANY, date), 'quoted B_ANY confirmed');
    assert.equal(await db.getReminderCompletion(emp, REM_B_QUOTE, date), null, 'B_QUOTE still pending');
    assert.equal(await db.getReminderCompletion(emp, REM_A_KW, date), null, 'A_KW untouched by chat B');

    // 5. Replying 'SIAP' in chat A confirms A_KW, still leaving B_QUOTE pending on B!
    await handleMessage({
      from: `${emp}@s.whatsapp.net`,
      body: 'SIAP',
      botId: DEFAULT_BOT_ID,
      reply: async () => null,
    });
    assert.ok(await db.getReminderCompletion(emp, REM_A_KW, date), 'A_KW confirmed with keyword');
    assert.equal(await db.getReminderCompletion(emp, REM_B_QUOTE, date), null, 'B_QUOTE still untouched');
  });
});
