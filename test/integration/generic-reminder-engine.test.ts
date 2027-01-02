import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.THROTTLE_PROFILE = 'trusted';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
  process.env.SIMULATE_TIME = 'true';
  process.env.SIMULATED_START_DATE = '2026-01-02';
  process.env.SIMULATED_START_TIME = '09:00';
});

import type { Job } from 'bullmq';
import { configure as configureTime } from '../../src/config/time';
import * as db from '../../src/db/database';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import { dispatchDueFollowups, recordDeliveryOutcome } from '../../src/modules/reminder-delivery';
import {
  _test as queueTest,
  closeReminderQueue,
  getReminderQueue,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { uniquePhone } from './support/real-deps';

const RUN = Date.now();
const reminderIds: string[] = [];
const phones: string[] = [];
const holidayDates: string[] = [];

function remId(suffix: string): string {
  const id = `gre_${RUN}_${suffix}`;
  reminderIds.push(id);
  return id;
}

async function seedVerifiedUser(name: string, hariKerja = [1, 2, 3, 4, 5]): Promise<string> {
  const phone = uniquePhone();
  phones.push(phone);
  await db.upsertUser(phone, name, 'user');
  await db.promoteUserToVerified(phone);
  await db.updateUserSetting(phone, 'hariKerja', JSON.stringify(hariKerja));
  return phone;
}

describe('Generic Reminder Engine — Scheduler, Worker & Follow-ups (integration)', () => {
  const sentMessages: Array<{ phone: string; text: string; msgId: string }> = [];
  let msgSeq = 0;

  beforeAll(async () => {
    configureTime({ date: '2026-01-02', time: '09:00' });
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async (phone, content) => {
      msgSeq += 1;
      const msgId = `wa-gre-${RUN}-${msgSeq}`;
      const text = typeof content === 'string' ? content : JSON.stringify(content);
      sentMessages.push({ phone, text, msgId });
      return { key: { id: msgId } };
    });
  });

  afterEach(async () => {
    sentMessages.length = 0;
    const prisma = getPrisma();
    for (const id of reminderIds.splice(0)) {
      await prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } });
      await prisma.autoResendState.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.reminderCompletion.deleteMany({ where: { reminderId: id } });
      await prisma.reminderParticipant.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { contains: phone } } });
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    for (const d of holidayDates.splice(0)) {
      await prisma.holiday.deleteMany({ where: { date: d } });
    }
    await getReminderQueue().obliterate({ force: true });
  });

  afterAll(async () => {
    configureTime({});
    waTest.setSendMessageOverride(null);
    waTest.setIsReady(false);
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('dispatches once reminder on onceDate and auto-deactivates it afterward', async () => {
    const phone = await seedVerifiedUser('Once User');
    const id = remId('once');
    await db.upsertReminderDefinition({
      id,
      title: 'Pengumuman Khusus',
      time: '09:00',
      scheduleType: 'once',
      onceDate: '2026-01-02',
      days: '[]',
      messageTemplate: 'Halo *{name}*, ini *{title}*.',
      target: 'custom',
      maxFollowups: 0,
      ackMode: 'none',
      followupStrategy: 'none',
      isActive: true,
    });
    await db.addReminderParticipant(id, phone);

    await schedulerTest.dispatchRemindersForMinute('09:00');

    const deliveries = await getPrisma().reminderDelivery.findMany({ where: { reminderId: id, phone } });
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0]!.status, 'QUEUED');

    const updated = await db.getReminderDefinitionById(id);
    assert.equal(updated?.isActive, false, 'once reminder must auto-deactivate after dispatch');
  });

  test('never schedules a reminder with deletedAt set', async () => {
    const phone = await seedVerifiedUser('Deleted Def User');
    const id = remId('deleted');
    await db.upsertReminderDefinition({
      id,
      title: 'Should Not Fire',
      time: '09:00',
      scheduleType: 'weekly',
      days: JSON.stringify([1, 2, 3, 4, 5]),
      messageTemplate: 'Halo *{name}*',
      target: 'custom',
      maxFollowups: 0,
      ackMode: 'none',
      followupStrategy: 'none',
      isActive: true,
    });
    await db.addReminderParticipant(id, phone);
    await getPrisma().reminderDefinition.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });

    await schedulerTest.dispatchRemindersForMinute('09:00');

    const deliveries = await getPrisma().reminderDelivery.findMany({ where: { reminderId: id } });
    assert.equal(deliveries.length, 0);
    assert.equal(await db.getReminderDefinitionById(id), null);
  });

  test('evaluates monthly first_workday (skipping holiday) and per-reminder respectHolidays/respectWorkingDays/respectMute flags', async () => {
    // 2026-01-01 is Thursday (holiday); 2026-01-02 is Friday (first workday of Jan 2026!)
    holidayDates.push('2026-01-01', '2026-01-02');
    await db.addHoliday('2026-01-01', 'Tahun Baru', true);

    // User only works Mon-Thu [1,2,3,4], NOT Friday (5), and has an active Mute window on 2026-01-02
    const phone = await seedVerifiedUser('Flags User', [1, 2, 3, 4]);
    await db.addLeaveRequest(phone, '2026-01-02', '2026-01-02', 'Cuti Mandiri', 'approved', 'self_service');

    // Monthly first_workday reminder that ignores workingDays and mute
    const firstWorkdayId = remId('first_wd');
    await db.upsertReminderDefinition({
      id: firstWorkdayId,
      title: 'Laporan Awal Bulan',
      time: '09:00',
      scheduleType: 'monthly',
      monthlyDayRule: 'first_workday',
      days: '[]',
      messageTemplate: 'Halo *{name}*, mohon kirim *{title}*.',
      target: 'custom',
      maxFollowups: 1,
      respectHolidays: true,
      respectWorkingDays: false,
      respectMute: false,
      isActive: true,
    });
    await db.addReminderParticipant(firstWorkdayId, phone);

    // Routine reminder with respectMute=true & respectWorkingDays=true should be skipped
    const skippedId = remId('skipped');
    await db.upsertReminderDefinition({
      id: skippedId,
      title: 'Rutin Mingguan',
      time: '09:00',
      scheduleType: 'weekly',
      days: '[5]',
      messageTemplate: 'Halo *{name}*, rutin.',
      target: 'custom',
      maxFollowups: 1,
      respectHolidays: true,
      respectWorkingDays: true,
      respectMute: true,
      isActive: true,
    });
    await db.addReminderParticipant(skippedId, phone);

    await schedulerTest.dispatchRemindersForMinute('09:00');

    const dispatchedFirst = await getPrisma().reminderDelivery.findMany({ where: { reminderId: firstWorkdayId, phone } });
    const dispatchedSkipped = await getPrisma().reminderDelivery.findMany({ where: { reminderId: skippedId, phone } });
    assert.equal(dispatchedFirst.length, 1, 'monthly first_workday with respectWorkingDays=false & respectMute=false must dispatch');
    assert.equal(dispatchedSkipped.length, 0, 'routine reminder with respectMute=true must be skipped');

    // Now add 2026-01-02 as a holiday and test respectHolidays=false vs respectHolidays=true
    await db.addHoliday('2026-01-02', 'Cuti Bersama', true);
    const ignoreHolidayId = remId('ignore_hol');
    await db.upsertReminderDefinition({
      id: ignoreHolidayId,
      title: 'Deadline Tetap Jalan',
      time: '09:05',
      scheduleType: 'weekly',
      days: '[5]',
      messageTemplate: 'Deadline *{title}* untuk *{name}*.',
      target: 'custom',
      maxFollowups: 0,
      respectHolidays: false,
      respectWorkingDays: false,
      respectMute: false,
      isActive: true,
    });
    await db.addReminderParticipant(ignoreHolidayId, phone);

    await schedulerTest.dispatchRemindersForMinute('09:05');

    const holDeliveries = await getPrisma().reminderDelivery.findMany({ where: { reminderId: ignoreHolidayId, phone } });
    assert.equal(holDeliveries.length, 1, 'respectHolidays=false must dispatch even on a holiday');
  });

  test('worker records waMessageId, skips pending & follow-ups for ackMode=none, and respects respectMute=false', async () => {
    const phone = await seedVerifiedUser('Worker User');
    await db.addLeaveRequest(phone, '2026-01-02', '2026-01-02', 'Cuti', 'approved', 'self_service');

    const oneWayId = remId('oneway');
    await db.upsertReminderDefinition({
      id: oneWayId,
      title: 'Info Satu Arah',
      time: '09:00',
      scheduleType: 'weekly',
      days: '[5]',
      messageTemplate: 'Info untuk *{name}*: *{title}*.',
      ackMode: 'none',
      followupStrategy: 'progressive',
      target: 'custom',
      maxFollowups: 3,
      respectMute: false,
      isActive: true,
    });

    const d = await getPrisma().reminderDelivery.create({
      data: {
        phone,
        date: '2026-01-02',
        reminderId: oneWayId,
        kind: 'INITIAL',
        slotTime: '09:00',
        status: 'QUEUED',
        botId: 'bot_default',
      },
    });

    const payload: ReminderJobPayload = {
      kind: 'initial',
      phone,
      reminderId: oneWayId,
      name: 'Worker User',
      maxFollowups: 3,
      date: '2026-01-02',
      expiresAtMs: Date.now() + 600_000,
      deliveryId: d.id,
      trusted: true,
    };
    await queueTest.processReminderJob({ id: 'job-oneway', data: payload } as unknown as Job<ReminderJobPayload>);

    const updatedDelivery = await getPrisma().reminderDelivery.findUnique({ where: { id: d.id } });
    assert.equal(updatedDelivery?.status, 'SENT');
    assert.ok(updatedDelivery?.waMessageId?.startsWith(`wa-gre-${RUN}-`), 'waMessageId must be persisted on ReminderDelivery');

    const pending = await db.listPendingReminders(phone, '2026-01-02');
    assert.equal(pending.length, 0, 'ackMode=none must not create PendingReminderContext');

    const autoResend = await getPrisma().autoResendState.findMany({ where: { phone, reminderId: oneWayId } });
    assert.equal(autoResend.length, 0, 'ackMode=none must schedule zero follow-ups');
  });

  test('supports none, periodic, and progressive follow-up strategies with custom/neutral templates and waMessageId on pending context', async () => {
    const phone = await seedVerifiedUser('Followup User');

    const periodicId = remId('periodic');
    await db.upsertReminderDefinition({
      id: periodicId,
      title: 'Laporan Harian',
      time: '09:00',
      scheduleType: 'weekly',
      days: '[5]',
      messageTemplate: 'Mohon isi *{title}*, *{name}*.',
      followupTemplate: 'Susulan ke-{count}/{max}: *{title}* untuk *{name}*.',
      ackMode: 'any_reply',
      followupStrategy: 'periodic',
      followupIntervalMinutes: 10,
      target: 'custom',
      maxFollowups: 2,
      isActive: true,
    });

    const d = await getPrisma().reminderDelivery.create({
      data: {
        phone,
        date: '2026-01-02',
        reminderId: periodicId,
        kind: 'INITIAL',
        slotTime: '09:00',
        status: 'QUEUED',
        botId: 'bot_default',
      },
    });

    await queueTest.processReminderJob({
      id: 'job-periodic',
      data: {
        kind: 'initial',
        phone,
        reminderId: periodicId,
        name: 'Followup User',
        maxFollowups: 2,
        date: '2026-01-02',
        expiresAtMs: Date.now() + 600_000,
        deliveryId: d.id,
        trusted: true,
      },
    } as unknown as Job<ReminderJobPayload>);

    // Verify PendingReminderContext has waMessageId
    const pendings = await db.listPendingReminders(phone, '2026-01-02');
    assert.equal(pendings.length, 1);
    assert.equal(pendings[0]!.reminderId, periodicId);
    assert.ok(pendings[0]!.waMessageId?.startsWith(`wa-gre-${RUN}-`));

    // Verify AutoResendState scheduled with 10-minute periodic delay
    const ar1 = await getPrisma().autoResendState.findUnique({
      where: { phone_date_reminderId: { phone, date: '2026-01-02', reminderId: periodicId } },
    });
    assert.ok(ar1, 'periodic strategy must schedule follow-up');
    assert.equal(ar1!.followupCount, 0);

    // Trigger follow-up dispatch with future nowIso
    const futureIso = new Date(Date.parse(ar1!.nextRunAt) + 60_000).toISOString();
    await dispatchDueFollowups(futureIso);

    const jobs = await getReminderQueue().getJobs(['waiting', 'delayed']);
    const fuJob = jobs.find((j) => j.data.kind === 'followup' && j.data.reminderId === periodicId);
    assert.ok(fuJob, 'follow-up job should be enqueued');
    if (fuJob?.data.kind === 'followup') {
      assert.equal(fuJob.data.message, 'Susulan ke-1/2: *Laporan Harian* untuk *Followup User*.');
      assert.ok(!fuJob.data.message.toLowerCase().includes('absen'));
      assert.ok(!fuJob.data.message.includes('Balas *1*'));
    }

    // Progressive strategy with custom intervals [7, 19]
    const progId = remId('prog');
    await db.upsertReminderDefinition({
      id: progId,
      title: 'Review Dokumen',
      time: '09:00',
      scheduleType: 'weekly',
      days: '[5]',
      messageTemplate: 'Review *{title}*.',
      ackMode: 'any_reply',
      followupStrategy: 'progressive',
      followupIntervals: [7, 19],
      target: 'custom',
      maxFollowups: 2,
      isActive: true,
    });

    await recordDeliveryOutcome(undefined, {
      status: 'SENT',
      followup: {
        phone,
        date: '2026-01-02',
        reminderId: progId,
        maxFollowups: 2,
        name: 'Followup User',
        reminderTitle: 'Review Dokumen',
        sentCount: 0,
      },
    });
    const arProg0 = await getPrisma().autoResendState.findUnique({
      where: { phone_date_reminderId: { phone, date: '2026-01-02', reminderId: progId } },
    });
    assert.ok(arProg0);

    await recordDeliveryOutcome(undefined, {
      status: 'SENT',
      followup: {
        phone,
        date: '2026-01-02',
        reminderId: progId,
        maxFollowups: 2,
        name: 'Followup User',
        reminderTitle: 'Review Dokumen',
        sentCount: 1,
      },
    });
    const arProg1 = await getPrisma().autoResendState.findUnique({
      where: { phone_date_reminderId: { phone, date: '2026-01-02', reminderId: progId } },
    });
    assert.ok(arProg1);
    const diffMinutes = Math.round((Date.parse(arProg1!.nextRunAt) - Date.parse(arProg0!.nextRunAt)) / 60_000);
    assert.ok(diffMinutes >= 11 && diffMinutes <= 13, `expected ~12m gap between 7m and 19m progressive delays, got ${diffMinutes}m`);
  });
});
