import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import * as db from '../../src/db/database';
import { getCurrentDate } from '../../src/config/time';
import { _test as waTest } from '../../src/modules/whatsapp';
import { baileysMessaging } from '../../src/adapters/messaging/baileys.adapter';
import * as reminderDelivery from '../../src/modules/reminder-delivery';
import {
  blockReachOut,
  clearReachOut,
  isReachOutBlocked,
} from '../../src/infra/reachout-suppression';
import { handleMessage, setPendingReminder } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';

const ADMIN_COMMANDS = [
  '#users',
  '#adduser',
  '#removeuser',
  '#broadcast',
  '#setdefault',
  '#statuspegawai',
  '#libur',
  '#test',
  '#reminderlist',
  '#reminderadd',
  '#reminderedit',
  '#reminderon',
  '#reminderoff',
  '#remindertest',
  '#syncholiday',
] as const;

const phones: string[] = [];
const leaveIds: number[] = [];
let seq = 0;

function waPhone(): string {
  seq += 1;
  return `62899${String(Date.now()).slice(-5)}${String(seq).padStart(3, '0')}`;
}

function trackPhone(phone: string): string {
  phones.push(phone);
  return phone;
}

function jid(phone: string): string {
  return `${phone}@s.whatsapp.net`;
}

type FakeMsgOpts = {
  selectedButtonId?: string | null;
  selectedRowId?: string | null;
  body?: string;
};

function fakeMsg(from: string, body: string, replies: string[], opts?: FakeMsgOpts): IncomingMessage {
  return {
    id: `t-${Date.now()}-${Math.random()}`,
    from,
    body: opts?.body ?? body,
    type: 'chat',
    selectedButtonId: opts?.selectedButtonId ?? null,
    selectedRowId: opts?.selectedRowId ?? null,
    raw: {},
    getContact: async () => ({ number: '', id: { user: '' } }),
    reply: async (text: string) => {
      replies.push(text);
    },
  };
}

async function send(phone: string, body: string, opts?: FakeMsgOpts): Promise<string[]> {
  const replies: string[] = [];
  await handleMessage(fakeMsg(jid(phone), body, replies, opts));
  return replies;
}

async function seedUser(role: 'admin' | 'user', name = 'Quick Reply User'): Promise<string> {
  const phone = trackPhone(waPhone());
  await userRepo.upsertUserRow(getPrisma(), phone, name, role);
  await userRepo.promoteUserToVerified(getPrisma(), phone);
  return phone;
}

async function expectReachOutCleared(phone: string): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    if (!(await isReachOutBlocked(phone))) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
  }
  assert.fail('reach-out block not cleared after inbound message');
}

describe('WhatsApp quick reply (1–4) dan setPendingReminder', () => {
  let sendTextSpy: ReturnType<typeof vi.spyOn>;
  let stopFollowupsSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-test' } }));
    sendTextSpy = vi.spyOn(baileysMessaging, 'sendText').mockResolvedValue({ key: { id: 'spy' } } as never);
    stopFollowupsSpy = vi.spyOn(reminderDelivery, 'stopFollowups').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    sendTextSpy.mockClear();
    stopFollowupsSpy.mockClear();
    const prisma = getPrisma();
    for (const id of leaveIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: String(id) } });
      await prisma.leaveRequest.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await clearReachOut(phone).catch(() => undefined);
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await userRepo.deleteUserCascade(prisma, phone).catch(() => undefined);
    }
  });

  afterAll(async () => {
    sendTextSpy.mockRestore();
    stopFollowupsSpy.mockRestore();
    waTest.setSendMessageOverride(null);
    await closeRedis();
    await disconnectPrisma();
  });

  test('setPendingReminder menyimpan konteks pending di DB', async () => {
    const phone = await seedUser('user');
    const date = getCurrentDate();
    await setPendingReminder(phone, 'absen_pagi');
    const rows = await getPrisma().pendingReminderContext.findMany({ where: { phone, date } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.reminderId, 'absen_pagi');
  });

  test('balasan 1: konfirmasi pending, completion, stopFollowups, hapus pending', async () => {
    const phone = await seedUser('user', 'Konfirm User');
    const date = getCurrentDate();
    await setPendingReminder(phone, 'absen_pagi');
    const replies = await send(phone, '1');
    assert.ok(replies.some((r) => r.includes('dikonfirmasi')), replies.join(' | '));

    const completion = await getPrisma().reminderCompletion.findUnique({
      where: { phone_date_reminderId: { phone, date, reminderId: 'absen_pagi' } },
    });
    assert.ok(completion);
    assert.equal(completion.method, 'manual');
    const pending = await getPrisma().pendingReminderContext.count({ where: { phone, date } });
    assert.equal(pending, 0);
    assert.equal(stopFollowupsSpy.mock.calls.length, 1);
    assert.deepEqual(stopFollowupsSpy.mock.calls[0]![0], 'replied');
    assert.equal(stopFollowupsSpy.mock.calls[0]![1].phone, phone);
    assert.equal(stopFollowupsSpy.mock.calls[0]![1].reminderId, 'absen_pagi');
  });

  test('balasan 1 tanpa pending: pesan graceful tanpa completion baru', async () => {
    const phone = await seedUser('user');
    const date = getCurrentDate();
    const before = await getPrisma().reminderCompletion.count({ where: { phone, date } });
    const replies = await send(phone, '1');
    assert.ok(replies.some((r) => r.includes('Tidak ada reminder')), replies.join(' | '));
    const after = await getPrisma().reminderCompletion.count({ where: { phone, date } });
    assert.equal(after, before);
    assert.equal(stopFollowupsSpy.mock.calls.length, 0);
  });

  test('beberapa pending: 1 bergiliran dan daftar sisa', async () => {
    const phone = await seedUser('user', 'Multi Pending');
    await setPendingReminder(phone, 'absen_pagi');
    await setPendingReminder(phone, 'absen_sore');
    const first = await send(phone, '1');
    assert.ok(first.some((r) => r.includes('dikonfirmasi')), first.join(' | '));
    assert.ok(first.some((r) => r.includes('Masih ada') && r.includes('1')), first.join(' | '));
    const second = await send(phone, '1');
    assert.ok(second.some((r) => r.includes('dikonfirmasi')), second.join(' | '));
    const date = getCurrentDate();
    assert.equal(
      await getPrisma().reminderCompletion.count({
        where: { phone, date, reminderId: { in: ['absen_pagi', 'absen_sore'] } },
      }),
      2,
    );
    assert.equal(await getPrisma().pendingReminderContext.count({ where: { phone, date } }), 0);
  });

  test('balasan 1 duplikat: idempotent, tidak completion kedua atau stopFollowups ulang', async () => {
    const phone = await seedUser('user', 'Dup User');
    const date = getCurrentDate();
    await setPendingReminder(phone, 'absen_pagi');
    await send(phone, '1');
    await setPendingReminder(phone, 'absen_pagi');
    const replies = await send(phone, '1');
    assert.ok(replies.some((r) => r.includes('sudah dikonfirmasi')), replies.join(' | '));
    assert.equal(
      await getPrisma().reminderCompletion.count({
        where: { phone, date, reminderId: 'absen_pagi' },
      }),
      1,
    );
    assert.equal(stopFollowupsSpy.mock.calls.length, 1);
  });

  test('balasan 2 snooze dan 3 cuti tanpa mutasi completion', async () => {
    const phone = await seedUser('user', 'Snooze User');
    const date = getCurrentDate();
    const before = await getPrisma().reminderCompletion.count({ where: { phone, date } });
    const snooze = await send(phone, '2');
    assert.ok(snooze.some((r) => r.includes('diingatkan kembali')), snooze.join(' | '));
    const leave = await send(phone, '3');
    assert.ok(leave.some((r) => r.includes('Cuti dicatat')), leave.join(' | '));
    assert.equal(await getPrisma().reminderCompletion.count({ where: { phone, date } }), before);
  });

  test('balasan 4 perjadin tanpa mutasi completion', async () => {
    const phone = await seedUser('user');
    const date = getCurrentDate();
    const before = await getPrisma().reminderCompletion.count({ where: { phone, date } });
    const replies = await send(phone, '4');
    assert.ok(replies.some((r) => r.includes('Perjadin dicatat')), replies.join(' | '));
    assert.equal(await getPrisma().reminderCompletion.count({ where: { phone, date } }), before);
  });

  test('selectedButtonId qr_1 dan selectedRowId qr_3 sebagai quick reply', async () => {
    const phone = await seedUser('user', 'Interactive');
    const date = getCurrentDate();
    await setPendingReminder(phone, 'absen_pagi');
    const buttonReplies: string[] = [];
    await handleMessage(
      fakeMsg(jid(phone), '', buttonReplies, { body: '', selectedButtonId: 'qr_1' }),
    );
    assert.ok(buttonReplies.some((r) => r.includes('dikonfirmasi')), buttonReplies.join(' | '));
    const rowReplies = await send(phone, '', { body: '', selectedRowId: 'qr_3' });
    assert.ok(rowReplies.some((r) => r.includes('Cuti dicatat')), rowReplies.join(' | '));
    assert.equal(
      await getPrisma().reminderCompletion.count({ where: { phone, date, reminderId: 'absen_pagi' } }),
      1,
    );
  });

  test('pengirim belum terdaftar: 1 masuk alur pendaftaran, bukan quick reply', async () => {
    const phone = trackPhone(waPhone());
    await userRepo.deleteUserCascade(getPrisma(), phone).catch(() => undefined);
    const replies = await send(phone, '1');
    assert.ok(
      replies.some((r) => r.includes('nama lengkap')) || replies.some((r) => r.includes('tidak valid')),
      replies.join(' | '),
    );
    assert.equal(await getPrisma().reminderCompletion.count({ where: { phone } }), 0);
  });

  test('user pause (isActive false) dan izin aktif: quick reply 1 tetap konfirmasi', async () => {
    const phone = await seedUser('user', 'Paused Leave');
    const today = getCurrentDate();
    await db.updateUserSetting(phone, 'isActive', false);
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone,
        startDate: today,
        endDate: today,
        reason: 'QR leave',
        status: 'approved',
      },
    });
    leaveIds.push(leave.id);
    await setPendingReminder(phone, 'absen_sore');
    const replies = await send(phone, '1');
    assert.ok(replies.some((r) => r.includes('dikonfirmasi')), replies.join(' | '));
    assert.ok(
      await getPrisma().reminderCompletion.findUnique({
        where: { phone_date_reminderId: { phone, date: today, reminderId: 'absen_sore' } },
      }),
    );
  });

  test('pesan masuk dari nomor terblokir 463 → clearReachOut (handleMessage)', async () => {
    const phone = await seedUser('user', 'ReachOut');
    await blockReachOut(phone, 60_000);
    assert.equal(await isReachOutBlocked(phone), true);
    const replies = await send(phone, '2');
    assert.ok(replies.some((r) => r.includes('diingatkan kembali')), replies.join(' | '));
    await expectReachOutCleared(phone);
    const audits = await getPrisma().adminAuditLog.count({ where: { targetId: phone } });
    assert.equal(audits, 0, 'handleMessage tidak merekonsiliasi notifikasi ack-463');
  });

  test('non-admin ditolak untuk perintah admin tanpa mutasi DB', async () => {
    const phone = await seedUser('user');
    const prisma = getPrisma();
    const before = {
      users: await prisma.user.count(),
      leaves: await prisma.leaveRequest.count(),
      completions: await prisma.reminderCompletion.count(),
      audits: await prisma.adminAuditLog.count(),
    };
    for (const cmd of ADMIN_COMMANDS) {
      await prisma.rateLimit.deleteMany({ where: { phone } });
      const replies = await send(phone, `${cmd} arg`);
      assert.ok(replies.some((r) => r.includes('khusus admin')), `${cmd}: ${replies.join(' | ')}`);
    }
    assert.deepEqual(
      {
        users: await prisma.user.count(),
        leaves: await prisma.leaveRequest.count(),
        completions: await prisma.reminderCompletion.count(),
        audits: await prisma.adminAuditLog.count(),
      },
      before,
    );
  });
});