import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import * as userRepo from '../../src/repositories/user.repository';
import { closeRedis } from '../../src/infra/redis';
import { closeReminderQueue, getReminderQueue } from '../../src/queues/reminder-queue';
import { dispatchDueFollowups, stopFollowups } from '../../src/modules/reminder-delivery';
import { getCurrentDate } from '../../src/config/time';
import { handleMessage, setPendingReminder } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';
import { baileysMessaging } from '../../src/adapters/messaging/baileys.adapter';

const DATE = '2026-08-24';
const NOW = '2026-08-24T08:00:00.000Z';
const phones: string[] = [];

async function seedDueFollowup(opts: { phone?: string; date?: string; followupCount?: number } = {}): Promise<string> {
  const phone = opts.phone ?? uniquePhone();
  const date = opts.date ?? DATE;
  if (!phones.includes(phone)) phones.push(phone);
  const prisma = getPrisma();
  await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
  await prisma.autoResendState.create({
    data: {
      phone,
      date,
      reminderId: 'absen_pagi',
      followupCount: opts.followupCount ?? 0,
      maxFollowups: 3,
      nextRunAt: `${date}T07:55:00.000Z`,
      name: 'Stop Test',
      reminderTitle: 'Absen Pagi',
    },
  });
  return phone;
}

/** Tick at `nowIso`, then report what this phone got: state left behind, deliveries, queued job. */
async function tickAndObserve(phone: string, date = DATE, nowIso = NOW) {
  await dispatchDueFollowups(nowIso);
  const prisma = getPrisma();
  return {
    states: await prisma.autoResendState.findMany({ where: { phone }, select: { date: true } }),
    deliveries: await prisma.reminderDelivery.count({ where: { phone } }),
    job: await getReminderQueue().getJob(`${phone}|${date}|absen_pagi|1`),
  };
}

function assertStopped(observed: Awaited<ReturnType<typeof tickAndObserve>>): void {
  assert.deepEqual(observed.states, [], 'state Follow-up harus hilang');
  assert.equal(observed.deliveries, 0, 'tidak boleh ada delivery Follow-up');
  assert.equal(observed.job, undefined, 'tidak boleh ada job Follow-up');
}

describe('ReminderDelivery lifecycle: penghentian Follow-up', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await getReminderQueue().remove(`${phone}|${DATE}|absen_pagi|1`);
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.pendingReminderContext.deleteMany({ where: { phone } });
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } }); // cascades deliveries
    }
  });

  afterAll(async () => {
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('balasan pegawai menghentikan Follow-up reminder itu saja', async () => {
    const phone = await seedDueFollowup();

    await stopFollowups('replied', { phone, date: DATE, reminderId: 'absen_pagi' });

    assertStopped(await tickAndObserve(phone));
  });

  test('balasan 1 lewat handleMessage menghentikan Follow-up', async () => {
    const date = getCurrentDate();
    // isLikelyPhone: 62 + 7–15 digits. uniquePhone() is longer than that.
    const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
    phones.push(phone);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
    await prisma.autoResendState.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${date}T07:55:00.000Z`,
        name: 'Stop Test',
        reminderTitle: 'Absen Pagi',
      },
    });
    await setPendingReminder(phone, 'absen_pagi');

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `stop-reply-${phone}`,
      from: `${phone}@s.whatsapp.net`,
      body: '1',
      type: 'chat',
      selectedButtonId: null,
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);

    assert.ok(replies.some((r) => r.includes('dikonfirmasi')), replies.join(' | '));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 0);
    assert.ok(
      await prisma.reminderCompletion.findUnique({
        where: { phone_date_reminderId: { phone, date, reminderId: 'absen_pagi' } },
      }),
    );
  });

  test('selectedButtonId qr_1 lewat handleMessage menghentikan Follow-up', async () => {
    const date = getCurrentDate();
    const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
    phones.push(phone);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
    await prisma.autoResendState.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${date}T07:55:00.000Z`,
        name: 'Stop Test',
        reminderTitle: 'Absen Pagi',
      },
    });
    await setPendingReminder(phone, 'absen_pagi');

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `stop-qr1-${phone}`,
      from: `${phone}@s.whatsapp.net`,
      body: '',
      type: 'buttons_response',
      selectedButtonId: 'qr_1',
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);

    assert.ok(replies.some((r) => r.includes('dikonfirmasi')), replies.join(' | '));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 0);
    assert.ok(
      await prisma.reminderCompletion.findUnique({
        where: { phone_date_reminderId: { phone, date, reminderId: 'absen_pagi' } },
      }),
    );
  });

  test('selectedRowId qr_3 lewat handleMessage tidak menghentikan Follow-up', async () => {
    const date = getCurrentDate();
    const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
    phones.push(phone);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
    await prisma.autoResendState.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${date}T07:55:00.000Z`,
        name: 'Stop Test',
        reminderTitle: 'Absen Pagi',
      },
    });
    await setPendingReminder(phone, 'absen_pagi');

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `stop-qr3-${phone}`,
      from: `${phone}@s.whatsapp.net`,
      body: '',
      type: 'list_response',
      selectedButtonId: null,
      selectedRowId: 'qr_3',
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);

    assert.ok(replies.some((r) => r.includes('Cuti dicatat')), replies.join(' | '));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 1);
    assert.equal(
      await prisma.reminderCompletion.count({
        where: { phone, date, reminderId: 'absen_pagi' },
      }),
      0,
    );
  });

  test('selectedButtonId qr_2 snooze lewat handleMessage tidak menghentikan Follow-up', async () => {
    const date = getCurrentDate();
    const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
    phones.push(phone);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
    await prisma.autoResendState.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${date}T07:55:00.000Z`,
        name: 'Stop Test',
        reminderTitle: 'Absen Pagi',
      },
    });
    await setPendingReminder(phone, 'absen_pagi');

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `stop-qr2-${phone}`,
      from: `${phone}@s.whatsapp.net`,
      body: '',
      type: 'buttons_response',
      selectedButtonId: 'qr_2',
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);

    assert.ok(replies.some((r) => r.includes('diingatkan kembali')), replies.join(' | '));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 1);
    assert.equal(
      await prisma.reminderCompletion.count({
        where: { phone, date, reminderId: 'absen_pagi' },
      }),
      0,
    );
  });

  test('selectedButtonId qr_4 perjadin lewat handleMessage tidak menghentikan Follow-up', async () => {
    const date = getCurrentDate();
    const phone = `62899${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 90) + 10)}`;
    phones.push(phone);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, phone, 'Stop Test', 'user');
    await prisma.autoResendState.create({
      data: {
        phone,
        date,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${date}T07:55:00.000Z`,
        name: 'Stop Test',
        reminderTitle: 'Absen Pagi',
      },
    });
    await setPendingReminder(phone, 'absen_pagi');

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `stop-qr4-${phone}`,
      from: `${phone}@s.whatsapp.net`,
      body: '',
      type: 'buttons_response',
      selectedButtonId: 'qr_4',
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);

    assert.ok(replies.some((r) => r.includes('Perjadin dicatat')), replies.join(' | '));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 1);
    assert.equal(
      await prisma.reminderCompletion.count({
        where: { phone, date, reminderId: 'absen_pagi' },
      }),
      0,
    );
  });

  test('leave_ok lewat handleMessage menghentikan Follow-up pemohon', async () => {
    const stamp = String(Date.now()).slice(-6);
    const admin = `62881${stamp}01`;
    const requester = `62881${stamp}02`;
    phones.push(admin, requester);
    const prisma = getPrisma();
    await userRepo.upsertUserRow(prisma, admin, 'Stop Admin', 'admin');
    await userRepo.upsertUserRow(prisma, requester, 'Stop Pemohon', 'user');
    await prisma.autoResendState.create({
      data: {
        phone: requester,
        date: DATE,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${DATE}T07:55:00.000Z`,
        name: 'Stop Pemohon',
        reminderTitle: 'Absen Pagi',
      },
    });
    const leave = await prisma.leaveRequest.create({
      data: { phone: requester, startDate: DATE, endDate: DATE, reason: 'handleMessage leave_ok', status: 'pending' },
    });
    const sendText = vi.spyOn(baileysMessaging, 'sendText').mockResolvedValue({ key: { id: 'ok' } } as never);

    const replies: string[] = [];
    const msg: IncomingMessage = {
      id: `leave-ok-${leave.id}`,
      from: `${admin}@s.whatsapp.net`,
      body: `leave_ok_${leave.id}`,
      type: 'chat',
      selectedButtonId: null,
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: '', id: { user: '' } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    };
    await handleMessage(msg);
    sendText.mockRestore();

    assert.ok(replies.some((r) => r.includes('disetujui')), replies.join(' | '));
    assert.equal((await prisma.leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'approved');
    assert.equal(await prisma.autoResendState.count({ where: { phone: requester } }), 0);
    await prisma.adminAuditLog.deleteMany({ where: { targetId: String(leave.id) } });
  });

  test('absensi tercatat menghentikan Follow-up saat tick', async () => {
    const phone = await seedDueFollowup();
    await getPrisma().reminderCompletion.create({
      data: { phone, date: DATE, reminderId: 'absen_pagi', confirmedAt: '07:30', method: 'manual' },
    });

    assertStopped(await tickAndObserve(phone));
  });

  test('cuti yang aktif menghentikan Follow-up saat tick', async () => {
    const phone = await seedDueFollowup();
    await getPrisma().leaveRequest.create({
      data: { phone, startDate: DATE, endDate: DATE, reason: 'sakit', status: 'approved' },
    });

    assertStopped(await tickAndObserve(phone));
  });

  test('persetujuan cuti menghentikan Follow-up selama periode cuti saja', async () => {
    const phone = await seedDueFollowup();
    await seedDueFollowup({ phone, date: '2026-08-25' });
    await seedDueFollowup({ phone, date: '2026-08-26' });

    await stopFollowups('on_leave', { phone, from: DATE, to: '2026-08-25' });

    const observed = await tickAndObserve(phone);
    assert.deepEqual(observed.states, [{ date: '2026-08-26' }], 'state di luar periode cuti tetap ada');
    assert.equal(observed.deliveries, 0);
    assert.equal(observed.job, undefined);
  });

  test('batas maksimum tercapai menghentikan Follow-up saat tick', async () => {
    const phone = await seedDueFollowup({ followupCount: 3 });

    assertStopped(await tickAndObserve(phone));
  });

  test('pembersihan harian menghapus state sebelum hari ini dan tidak menyisakannya', async () => {
    // Dates far before every other suite's seeds: integration files run concurrently on one DB.
    const phone = await seedDueFollowup({ date: '2025-01-01' });
    await seedDueFollowup({ phone, date: '2025-01-02' });

    await stopFollowups('daily_cleanup', { olderThan: '2025-01-02' });

    const observed = await tickAndObserve(phone, '2025-01-02', '2025-01-02T06:00:00.000Z');
    assert.deepEqual(observed.states, [{ date: '2025-01-02' }], 'state hari ini tidak ikut dihapus');
    assert.equal(observed.deliveries, 0);
  });
});
