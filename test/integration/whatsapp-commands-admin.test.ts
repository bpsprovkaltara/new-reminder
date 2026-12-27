import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import * as db from '../../src/db/database';
import { getCurrentDate } from '../../src/config/time';
import { _test as waTest } from '../../src/modules/whatsapp';
import * as reminderDelivery from '../../src/modules/reminder-delivery';
import * as notificationQueue from '../../src/queues/notification-queue';
import { baileysMessaging } from '../../src/adapters/messaging/baileys.adapter';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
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
const holidayDates: string[] = [];
const extraReminderIds: string[] = [];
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

function fakeMsg(from: string, body: string, replies: string[]): IncomingMessage {
  return {
    id: `t-${Date.now()}-${Math.random()}`,
    from,
    body,
    type: 'chat',
    selectedButtonId: null,
    selectedRowId: null,
    raw: {},
    getContact: async () => ({ number: '', id: { user: '' } }),
    reply: async (text: string) => {
      replies.push(text);
    },
  };
}

function jid(phone: string): string {
  return `${phone}@s.whatsapp.net`;
}

async function send(phone: string, body: string): Promise<string[]> {
  const replies: string[] = [];
  await handleMessage(fakeMsg(jid(phone), body, replies));
  return replies;
}

async function seedUser(role: 'admin' | 'user', name = 'WA Admin Cmd'): Promise<string> {
  const phone = trackPhone(waPhone());
  await userRepo.upsertUserRow(getPrisma(), phone, name, role);
  await userRepo.promoteUserToVerified(getPrisma(), phone);
  return phone;
}

async function auditWhatsapp(
  action: string,
  targetId: string | null,
  actorPhone: string,
): Promise<void> {
  const prisma = getPrisma();
  const row = await prisma.adminAuditLog.findFirst({
    where: { action, ...(targetId !== null ? { targetId } : {}) },
    orderBy: { createdAt: 'desc' },
  });
  assert.ok(row, `audit ${action} missing`);
  const meta = row.metadata as { channel?: string; actorPhone?: string };
  assert.equal(meta.channel, 'whatsapp');
  assert.equal(meta.actorPhone, actorPhone);
}

describe('WhatsApp admin commands', () => {
  let sendTextSpy: ReturnType<typeof vi.spyOn>;
  let stopFollowupsSpy: ReturnType<typeof vi.spyOn>;
  let dispatchInitialSpy: ReturnType<typeof vi.spyOn>;
  let enqueueBroadcastSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-test' } }));
    sendTextSpy = vi.spyOn(baileysMessaging, 'sendText').mockResolvedValue({ key: { id: 'spy' } } as never);
    stopFollowupsSpy = vi.spyOn(reminderDelivery, 'stopFollowups').mockResolvedValue(undefined);
    dispatchInitialSpy = vi.spyOn(reminderDelivery, 'dispatchInitial');
    enqueueBroadcastSpy = vi.spyOn(notificationQueue, 'enqueueBroadcast');
  });

  afterEach(async () => {
    sendTextSpy.mockClear();
    stopFollowupsSpy.mockClear();
    dispatchInitialSpy.mockReset();
    enqueueBroadcastSpy.mockReset();
    const prisma = getPrisma();
    for (const id of leaveIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: String(id) } });
      await prisma.leaveRequest.deleteMany({ where: { id } });
    }
    for (const id of extraReminderIds.splice(0)) {
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const date of holidayDates.splice(0)) {
      await prisma.holiday.deleteMany({ where: { date } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.adminAuditLog.deleteMany({
        where: { metadata: { path: ['actorPhone'], equals: phone } },
      });
      await userRepo.deleteUserCascade(prisma, phone).catch(() => undefined);
    }
    const pagi = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_pagi' } });
    const sore = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_sore' } });
    if (pagi?.deletedAt) {
      await prisma.reminderDefinition.update({
        where: { id: 'absen_pagi' },
        data: { deletedAt: null, isActive: true },
      });
    }
    if (sore?.deletedAt) {
      await prisma.reminderDefinition.update({
        where: { id: 'absen_sore' },
        data: { deletedAt: null, isActive: true },
      });
    }
    if (pagi && pagi.time !== '07:25') {
      await db.upsertReminderDefinition({
        id: 'absen_pagi',
        title: pagi.title,
        time: '07:25',
        days: pagi.days as string,
        messageTemplate: pagi.messageTemplate,
        target: pagi.target,
        maxFollowups: pagi.maxFollowups,
        isActive: pagi.isActive,
      });
    }
    if (sore && sore.time !== '16:05') {
      await db.upsertReminderDefinition({
        id: 'absen_sore',
        title: sore.title,
        time: '16:05',
        days: sore.days as string,
        messageTemplate: sore.messageTemplate,
        target: sore.target,
        maxFollowups: sore.maxFollowups,
        isActive: sore.isActive,
      });
    }
  });

  afterAll(async () => {
    sendTextSpy.mockRestore();
    stopFollowupsSpy.mockRestore();
    dispatchInitialSpy.mockRestore();
    enqueueBroadcastSpy.mockRestore();
    waTest.setSendMessageOverride(null);
    await closeRedis();
    await disconnectPrisma();
  });

  test('leave_no: non-admin ditolak tanpa mutasi', async () => {
    const user = await seedUser('user');
    const requester = await seedUser('user');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-05',
        endDate: '2026-06-06',
        reason: 'no admin',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    const replies = await send(user, `leave_no_${leave.id}`);
    assert.ok(replies.some((r) => r.includes('Hanya admin')), replies.join(' | '));
    assert.equal((await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'pending');
  });

  test('leave_ok: non-admin ditolak tanpa mutasi', async () => {
    const user = await seedUser('user');
    const requester = await seedUser('user', 'Req');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-01',
        endDate: '2026-06-02',
        reason: 'uji',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    const replies = await send(user, `leave_ok_${leave.id}`);
    assert.ok(replies.some((r) => r.includes('Hanya admin')), replies.join(' | '));
    assert.equal((await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'pending');
    const audits = await getPrisma().adminAuditLog.count({ where: { targetId: String(leave.id) } });
    assert.equal(audits, 0);
  });

  test('leave_ok: tidak ditemukan atau sudah diproses', async () => {
    const admin = await seedUser('admin');
    const missing = await send(admin, 'leave_ok_987654321');
    assert.ok(missing.some((r) => r.includes('tidak ditemukan') || r.includes('sudah diproses')), missing.join(' | '));

    const requester = await seedUser('user');
    const done = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-03',
        endDate: '2026-06-04',
        reason: 'done',
        status: 'approved',
      },
    });
    leaveIds.push(done.id);
    const again = await send(admin, `leave_ok_${done.id}`);
    assert.ok(again.some((r) => r.includes('tidak ditemukan') || r.includes('sudah diproses')), again.join(' | '));
  });

  test('leave_ok: setujui, stopFollowups, notify, audit', async () => {
    const admin = await seedUser('admin');
    const requester = await seedUser('user', 'Pemohon');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-10',
        endDate: '2026-06-12',
        reason: 'approve uji',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    const replies = await send(admin, `leave_ok_${leave.id}`);
    assert.ok(replies.some((r) => r.includes('disetujui')), replies.join(' | '));
    assert.equal((await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'approved');
    assert.equal(stopFollowupsSpy.mock.calls.length, 1);
    assert.deepEqual(stopFollowupsSpy.mock.calls[0]![0], 'on_leave');
    assert.equal(stopFollowupsSpy.mock.calls[0]![1].phone, requester);
    assert.ok(sendTextSpy.mock.calls.some(([to]) => to === requester));
    await auditWhatsapp('wa_leave_approve', String(leave.id), admin);
  });

  test('leave_no: tolak, notify, audit', async () => {
    const admin = await seedUser('admin');
    const requester = await seedUser('user', 'Ditolak');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-15',
        endDate: '2026-06-16',
        reason: 'reject uji',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    const replies = await send(admin, `leave_no_${leave.id}`);
    assert.ok(replies.some((r) => r.includes('ditolak')), replies.join(' | '));
    assert.equal((await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'rejected');
    assert.ok(sendTextSpy.mock.calls.some(([to]) => to === requester));
    await auditWhatsapp('wa_leave_reject', String(leave.id), admin);
  });

  test('leave: keputusan ganda ditolak', async () => {
    const admin = await seedUser('admin');
    const requester = await seedUser('user');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-06-20',
        endDate: '2026-06-21',
        reason: 'double',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    await send(admin, `leave_ok_${leave.id}`);
    const second = await send(admin, `leave_no_${leave.id}`);
    assert.ok(second.some((r) => r.includes('tidak ditemukan') || r.includes('sudah diproses')), second.join(' | '));
    assert.equal((await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'approved');
  });

  test.todo('#users kosong: getAllUsers global di integration DB tidak bisa dikosongkan');

  test('#users: daftar dengan marker role admin', async () => {
    const admin = await seedUser('admin', 'Admin Crown');
    await seedUser('user', 'Biasa');
    const replies = await send(admin, '#users');
    const body = replies.join('\n');
    assert.ok(body.includes('Daftar User'), body);
    assert.ok(body.includes('Admin Crown'), body);
    assert.ok(body.includes('👑'), body);
  });

  test('#adduser: format, nomor, duplikat, sukses + audit', async () => {
    const admin = await seedUser('admin');
    assert.ok((await send(admin, '#adduser'))[0]?.includes('Format'));
    assert.ok((await send(admin, '#adduser 123 Nama'))[0]?.includes('tidak valid'));
    const target = trackPhone(waPhone());
    await userRepo.upsertUserRow(getPrisma(), target, 'Lama', 'user');
    const dup = await send(admin, `#adduser ${target} Nama Baru`);
    assert.ok(dup.some((r) => r.includes('berhasil')), dup.join(' | '));
    assert.equal((await getPrisma().user.findUnique({ where: { phone: target } }))?.name, 'Nama Baru');
    await auditWhatsapp('wa_user_upsert', target, admin);

    const fresh = trackPhone(waPhone());
    await send(admin, `#adduser ${fresh} User Baru`);
    assert.ok(await getPrisma().user.findUnique({ where: { phone: fresh } }));
    await auditWhatsapp('wa_user_upsert', fresh, admin);
  });

  test('#removeuser: format, tidak dikenal, sukses + audit', async () => {
    const admin = await seedUser('admin');
    assert.ok((await send(admin, '#removeuser'))[0]?.includes('Format'));
    assert.ok((await send(admin, '#removeuser 6280011122233'))[0]?.includes('tidak ditemukan'));
    const target = await seedUser('user', 'Hapus');
    const ok = await send(admin, `#removeuser ${target}`);
    assert.ok(ok.some((r) => r.includes('dihapus')), ok.join(' | '));
    assert.equal(await getPrisma().user.findUnique({ where: { phone: target } }), null);
    await auditWhatsapp('wa_user_remove', target, admin);
    phones.splice(phones.indexOf(target), 1);
  });

  test('#broadcast: teks kosong dan sukses (enqueueBroadcast) + audit', async () => {
    const admin = await seedUser('admin');
    const recipient = await seedUser('user', 'Blast Target');
    await db.promoteUserToVerified(recipient);
    await db.confirmReminderCompletion(recipient, 'absen_pagi', 'manual', getCurrentDate(), '07:25');
    assert.ok((await send(admin, '#broadcast'))[0]?.includes('Format'));

    enqueueBroadcastSpy.mockResolvedValue({ enqueued: 1, notificationIds: ['n-1'] });
    const preview = await send(admin, '#broadcast Halo semua');
    assert.ok(preview.some((r) => r.includes('Pratinjau Broadcast')), preview.join(' | '));
    assert.equal(enqueueBroadcastSpy.mock.calls.length, 0, 'must not enqueue before confirmation');

    const ok = await send(admin, 'KIRIM');
    assert.ok(ok.some((r) => r.includes('Diantrikan')), ok.join(' | '));
    assert.equal(enqueueBroadcastSpy.mock.calls.length, 1);
    const args = enqueueBroadcastSpy.mock.calls[0]![0];
    assert.ok(args.phones.includes(recipient));
    assert.ok(args.message.includes('Halo semua'));
    await auditWhatsapp('wa_broadcast', null, admin);
  });

  test('#setdefault: tampil, validasi, sukses + audit', async () => {
    const admin = await seedUser('admin');
    const show = await send(admin, '#setdefault');
    assert.ok(show.some((r) => r.includes('Waktu Default')), show.join(' | '));
    assert.ok((await send(admin, '#setdefault tengahari 08:00'))[0]?.includes('pagi atau sore'));
    assert.ok((await send(admin, '#setdefault pagi 99:99'))[0]?.includes('tidak valid'));
    const ok = await send(admin, '#setdefault pagi 07:30');
    assert.ok(ok.some((r) => r.includes('07:30')), ok.join(' | '));
    await auditWhatsapp('wa_set_default', null, admin);
  });

  test('#libur: daftar, tambah, tanggal invalid', async () => {
    const admin = await seedUser('admin');
    const date = '2031-05-01';
    holidayDates.push(date);
    await send(admin, `#libur ${date} Libur Uji`);
    const list = await send(admin, '#libur');
    assert.ok(list.some((r) => r.includes(date)), list.join(' | '));
    assert.ok((await send(admin, '#libur bukan-tanggal'))[0]?.includes('Format'));
    await auditWhatsapp('wa_holiday', date, admin);
  });

  test.todo('#libur hapus: belum ada handler deleteHoliday di message.controller');

  test('#syncholiday: fetch eksternal distub', async () => {
    const admin = await seedUser('admin');
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([{ date: '2031-12-25', name: 'Natal Uji' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const replies = await send(admin, '#syncholiday');
      assert.ok(replies.some((r) => r.includes('Sinkronisasi')), replies.join(' | '));
      await auditWhatsapp('wa_holiday_sync', null, admin);
    } finally {
      globalThis.fetch = original;
    }
  });

  test('#statuspegawai', async () => {
    const admin = await seedUser('admin');
    const replies = await send(admin, '#statuspegawai');
    assert.ok(replies.some((r) => r.includes('Status Pegawai')), replies.join(' | '));
    assert.ok(replies.some((r) => r.includes('Total user')), replies.join(' | '));
  });

  test('#adduser normalizes 0-prefix and plus numbers', async () => {
    const admin = await seedUser('admin');
    const local = trackPhone(`62899${String(Date.now()).slice(-5)}901`);
    const zero = `0${local.slice(2)}`;
    const ok = await send(admin, `#adduser ${zero} Nama Nol`);
    assert.ok(ok.some((r) => r.includes('berhasil')), ok.join(' | '));
    assert.ok(await getPrisma().user.findUnique({ where: { phone: local } }));

    const plusPhone = trackPhone(`62899${String(Date.now()).slice(-5)}902`);
    const plus = await send(admin, `#adduser +${plusPhone} Nama Plus`);
    assert.ok(plus.some((r) => r.includes('berhasil')), plus.join(' | '));
  });

  test('#removeuser menolak menghapus admin', async () => {
    const admin = await seedUser('admin');
    const other = await seedUser('admin', 'Admin Lain');
    const replies = await send(admin, `#removeuser ${other}`);
    assert.ok(replies.some((r) => r.includes('admin tidak dapat dihapus')), replies.join(' | '));
    assert.ok(await getPrisma().user.findUnique({ where: { phone: other } }));
  });

  test('#setdefault sore sukses', async () => {
    const admin = await seedUser('admin');
    const ok = await send(admin, '#setdefault sore 16:20');
    assert.ok(ok.some((r) => r.includes('16:20')), ok.join(' | '));
  });

  test('#test tanpa id memakai absen_pagi', async () => {
    const admin = await seedUser('admin');
    dispatchInitialSpy.mockResolvedValue(99);
    const replies = await send(admin, '#test');
    assert.ok(replies.some((r) => r.includes('antrean')), replies.join(' | '));
    assert.equal(dispatchInitialSpy.mock.calls[0]![0].reminderId, 'absen_pagi');
  });

  test('#test and #setdefault do not throw after absen_pagi is deleted', async () => {
    const admin = await seedUser('admin');
    await getPrisma().reminderDefinition.update({
      where: { id: 'absen_pagi' },
      data: { deletedAt: new Date(), isActive: false },
    });
    const testReplies = await send(admin, '#test');
    assert.ok(
      testReplies.some((r) => r.includes('tidak ditemukan')),
      testReplies.join(' | '),
    );
    const setReplies = await send(admin, '#setdefault pagi 07:40');
    assert.ok(
      setReplies.some((r) => r.includes('07:40')),
      setReplies.join(' | '),
    );
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id: 'absen_pagi' } });
    assert.ok(row?.deletedAt);
    assert.equal(row?.time, '07:25');
  });

  test('#test: reminder tidak ada, adhoc dispatch, #remindertest', async () => {
    const admin = await seedUser('admin');
    const missing = await send(admin, '#test tidak_ada_reminder');
    assert.ok(missing.some((r) => r.includes('tidak ditemukan')), missing.join(' | '));

    dispatchInitialSpy.mockResolvedValue(42);
    const ok = await send(admin, '#test absen_pagi');
    assert.ok(ok.some((r) => r.includes('antrean')), ok.join(' | '));
    assert.equal(dispatchInitialSpy.mock.calls.length, 1);
    assert.equal(dispatchInitialSpy.mock.calls[0]![0].mode, 'adhoc');

    dispatchInitialSpy.mockClear();
    dispatchInitialSpy.mockResolvedValue(43);
    const rt = await send(admin, '#remindertest absen_sore');
    assert.ok(rt.some((r) => r.includes('antrean')), rt.join(' | '));
    assert.equal(dispatchInitialSpy.mock.calls[0]![0].reminderId, 'absen_sore');
  });

  test('#reminderlist', async () => {
    const admin = await seedUser('admin');
    const replies = await send(admin, '#reminderlist');
    assert.ok(replies.some((r) => r.includes('Daftar Reminder')), replies.join(' | '));
    assert.ok(replies.some((r) => r.includes('absen_pagi')), replies.join(' | '));
  });

  test('#reminderadd: format, hari, duplikat id, sukses', async () => {
    const admin = await seedUser('admin');
    const id = 'wa_admin_rem_add';
    extraReminderIds.push(id);
    assert.ok((await send(admin, '#reminderadd'))[0]?.includes('Format'));
    await send(
      admin,
      '#reminderadd BAD-ID|t|08:00|1,2,3,4,5|tpl',
    );
    assert.ok(!(await getPrisma().reminderDefinition.findUnique({ where: { id } })));
    assert.ok(
      (await send(admin, `#reminderadd ${id}|T|08:00|9,9|tpl`))[0]?.includes('hari tidak valid'),
    );
    const line = `${id}|Judul|09:15|1,2,3|Halo|dunia`;
    await send(admin, `#reminderadd ${line}`);
    await send(admin, `#reminderadd ${id}|Judul2|09:15|1,2,3|tpl2`);
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.equal(row?.title, 'Judul2');
    await auditWhatsapp('wa_reminder_create', id, admin);
  });

  test('#reminderedit: tidak ada, sukses', async () => {
    const admin = await seedUser('admin');
    assert.ok(
      (await send(admin, '#reminderedit hilang|a|08:00|1|x'))[0]?.includes('tidak ditemukan'),
    );
    const id = 'wa_admin_rem_edit';
    extraReminderIds.push(id);
    await db.upsertReminderDefinition({
      id,
      title: 'Awal',
      time: '08:00',
      days: JSON.stringify([1]),
      messageTemplate: 'tpl',
      target: 'all_active',
      maxFollowups: 1,
      isActive: true,
    });
    await send(admin, `#reminderedit ${id}|Edit|10:00|1,2|pesan baru`);
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id } });
    assert.equal(row?.title, 'Edit');
    assert.equal(row?.time, '10:00');
    await auditWhatsapp('wa_reminder_update', id, admin);
  });

  test('#reminderon/#reminderoff: tidak dikenal dan toggle', async () => {
    const admin = await seedUser('admin');
    assert.ok((await send(admin, '#reminderon ghost'))[0]?.includes('tidak ditemukan'));
    const id = 'wa_admin_rem_toggle';
    extraReminderIds.push(id);
    await db.upsertReminderDefinition({
      id,
      title: 'Toggle',
      time: '08:00',
      days: JSON.stringify([1]),
      messageTemplate: 'tpl',
      target: 'all_active',
      maxFollowups: 1,
      isActive: false,
    });
    await send(admin, `#reminderon ${id}`);
    assert.equal(
      (await getPrisma().reminderDefinition.findUnique({ where: { id } }))?.isActive,
      true,
    );
    await auditWhatsapp('wa_reminder_toggle', id, admin);
    await send(admin, `#reminderoff ${id}`);
    assert.equal(
      (await getPrisma().reminderDefinition.findUnique({ where: { id } }))?.isActive,
      false,
    );
  });

  test('non-admin ditolak untuk setiap perintah admin + leave_ok/no tanpa mutasi DB', async () => {
    const user = await seedUser('user');
    const admin = await seedUser('admin');
    const requester = await seedUser('user', 'RL User');
    const leave = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-07-01',
        endDate: '2026-07-02',
        reason: 'rl',
        status: 'pending',
      },
    });
    leaveIds.push(leave.id);
    const prisma = getPrisma();
    const before = {
      users: await prisma.user.count(),
      leaves: await prisma.leaveRequest.count(),
      audits: await prisma.adminAuditLog.count(),
      reminders: await prisma.reminderDefinition.count(),
      holidays: await prisma.holiday.count(),
    };
    for (const cmd of ADMIN_COMMANDS) {
      await prisma.rateLimit.deleteMany({ where: { phone: user } });
      const replies = await send(user, `${cmd} arg`);
      assert.ok(replies.some((r) => r.includes('khusus admin')), `${cmd}: ${replies.join(' | ')}`);
    }
    await send(user, `leave_ok_${leave.id}`);
    await send(user, `leave_no_${leave.id}`);
    assert.equal((await prisma.leaveRequest.findUnique({ where: { id: leave.id } }))?.status, 'pending');
    assert.deepEqual(
      {
        users: await prisma.user.count(),
        leaves: await prisma.leaveRequest.count(),
        audits: await prisma.adminAuditLog.count(),
        reminders: await prisma.reminderDefinition.count(),
        holidays: await prisma.holiday.count(),
      },
      before,
    );
    void admin;
  });
});