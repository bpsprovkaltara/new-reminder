import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

const hoisted = vi.hoisted(() => {
  const primaryAdminPhone = `6289712345601`;
  process.env.PRIMARY_ADMIN = primaryAdminPhone;
  return { primaryAdminPhone };
});

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import * as db from '../../src/db/database';
import { defaults } from '../../src/config/defaults';
import { getCurrentDate } from '../../src/config/time';
import { _test as waTest } from '../../src/modules/whatsapp';
import { baileysMessaging } from '../../src/adapters/messaging/baileys.adapter';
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
const holidayDates: string[] = [];
const extraReminderIds: string[] = [];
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

async function seedUser(role: 'admin' | 'user', name = 'Cmd Test User'): Promise<string> {
  const phone = trackPhone(waPhone());
  await userRepo.upsertUserRow(getPrisma(), phone, name, role);
  await userRepo.promoteUserToVerified(getPrisma(), phone);
  return phone;
}


describe('WhatsApp user commands', () => {
  let sendTextSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-test' } }));
    sendTextSpy = vi.spyOn(baileysMessaging, 'sendText').mockResolvedValue({ key: { id: 'spy' } } as never);
  });

  afterEach(async () => {
    sendTextSpy.mockClear();
    const prisma = getPrisma();
    for (const id of extraReminderIds.splice(0)) {
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const date of holidayDates.splice(0)) {
      await prisma.holiday.deleteMany({ where: { date } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await userRepo.deleteUserCascade(prisma, phone).catch(() => undefined);
    }
    const pagi = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_pagi' } });
    const sore = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_sore' } });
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
    waTest.setSendMessageOverride(null);
    await closeRedis();
    await disconnectPrisma();
  });

  test('pengirim baru: alur pendaftaran (nama valid, terlalu pendek, angka, #cmd, PRIMARY_ADMIN)', async () => {
    const phone = trackPhone(waPhone());
    await userRepo.deleteUserCascade(getPrisma(), phone).catch(() => undefined);

    const welcome = await send(phone, 'hai');
    assert.ok(welcome.some((r) => r.includes('nama lengkap')), welcome.join(' | '));

    const tooShort = await send(phone, 'A');
    assert.ok(tooShort.some((r) => r.includes('tidak valid')), tooShort.join(' | '));

    const numeric = await send(phone, '12345');
    assert.ok(numeric.some((r) => r.includes('tidak valid')), numeric.join(' | '));

    const duringCmd = await send(phone, '#help');
    assert.ok(duringCmd.some((r) => r.includes('pendaftaran')), duringCmd.join(' | '));

    const ok = await send(phone, 'Budi Santoso');
    assert.ok(ok.some((r) => r.includes('berhasil')), ok.join(' | '));
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.name, 'Budi Santoso');
    assert.equal(user?.role, 'user');

    const adminPhone = trackPhone(hoisted.primaryAdminPhone);
    await userRepo.deleteUserCascade(getPrisma(), adminPhone).catch(() => undefined);
    await send(adminPhone, 'start');
    const adminReg = await send(adminPhone, 'Admin Utama');
    assert.ok(adminReg.some((r) => r.includes('berhasil')), adminReg.join(' | '));
    const adminUser = await getPrisma().user.findUnique({ where: { phone: adminPhone } });
    assert.equal(adminUser?.role, 'admin');
    assert.equal(defaults.PRIMARY_ADMIN, adminPhone);
  });

  test('#help: varian user vs admin', async () => {
    const user = await seedUser('user');
    const admin = await seedUser('admin', 'Admin Help');

    const userHelp = await send(user, '#help');
    assert.ok(userHelp.some((r) => r.includes('Perintah Pengguna')), userHelp.join(' | '));
    assert.ok(!userHelp.some((r) => r.includes('Perintah Admin')), userHelp.join(' | '));

    const adminHelp = await send(admin, '#help');
    assert.ok(adminHelp.some((r) => r.includes('Perintah Admin')), adminHelp.join(' | '));
  });

  test('#status: libur, izin aktif, normal (sudah/belum)', async () => {
    const phone = await seedUser('user', 'Status User');
    const today = getCurrentDate();

    holidayDates.push(today);
    await db.addHoliday(today, 'Hari Uji');
    const holidayReplies = await send(phone, '#status');
    assert.ok(holidayReplies.some((r) => r.includes('Hari libur')), holidayReplies.join(' | '));
    await getPrisma().holiday.deleteMany({ where: { date: today } });
    holidayDates.pop();

    await getPrisma().leaveRequest.create({
      data: {
        phone,
        startDate: today,
        endDate: today,
        reason: 'Cuti uji',
        status: 'approved',
      },
    });
    const leaveReplies = await send(phone, '#status');
    assert.ok(leaveReplies.some((r) => r.includes('Izin/Cuti')), leaveReplies.join(' | '));
    await getPrisma().leaveRequest.deleteMany({ where: { phone } });

    await db.confirmReminderCompletion(phone, 'absen_pagi', 'manual', today, '07:30');
    const normalReplies = await send(phone, '#status');
    const body = normalReplies.join('\n');
    assert.ok(body.includes('sudah') || body.includes('✅'), body);
    assert.ok(body.includes('belum') || body.includes('⏳'), body);
  });

  test('#waktu', async () => {
    const phone = await seedUser('user');
    const replies = await send(phone, '#waktu');
    assert.ok(replies.some((r) => r.includes('Waktu sistem')), replies.join(' | '));
    assert.ok(replies.some((r) => r.includes('WITA')), replies.join(' | '));
  });

  test('#jadwal: JSON hari rusak memakai fallback default', async () => {
    const phone = await seedUser('user');
    const id = 'wa_jadwal_bad_days';
    extraReminderIds.push(id);
    await db.upsertReminderDefinition({
      id,
      title: 'Uji Jadwal',
      time: '08:00',
      days: 'not-json',
      messageTemplate: 'tpl',
      target: 'all_active',
      maxFollowups: 1,
      isActive: true,
    });
    const replies = await send(phone, '#jadwal');
    const body = replies.join('\n');
    assert.ok(body.includes('Uji Jadwal'), body);
    assert.ok(body.includes('Sen'), body);
  });

  test('#setwaktu: format, tipe, jam, reminder hilang, sukses', async () => {
    const phone = await seedUser('user');
    const prisma = getPrisma();

    assert.ok((await send(phone, '#setwaktu'))[0]?.includes('Format'));
    assert.ok((await send(phone, '#setwaktu tengahari 08:00'))[0]?.includes('pagi atau sore'));
    assert.ok((await send(phone, '#setwaktu pagi 99:99'))[0]?.includes('tidak valid'));

    await prisma.reminderDefinition.delete({ where: { id: 'absen_pagi' } });
    assert.ok((await send(phone, '#setwaktu pagi 07:30'))[0]?.includes('tidak ditemukan'));
    await db.upsertReminderDefinition({
      id: 'absen_pagi',
      title: 'Absen Pagi',
      time: '07:25',
      days: JSON.stringify([1, 2, 3, 4, 5]),
      messageTemplate: 'tpl',
      target: 'all_active',
      maxFollowups: 3,
      isActive: true,
    });

    const ok = await send(phone, '#setwaktu pagi 07:40');
    assert.ok(ok.some((r) => r.includes('07:40')), ok.join(' | '));
    const row = await prisma.reminderDefinition.findUnique({ where: { id: 'absen_pagi' } });
    assert.equal(row?.time, '07:40');
  });

  test('#hari: tampil, invalid, 7→0, sukses', async () => {
    const phone = await seedUser('user');
    const show = await send(phone, '#hari');
    assert.ok(show.some((r) => r.includes('Hari kerja')), show.join(' | '));

    const bad = await send(phone, '#hari 0,8');
    assert.ok(bad.some((r) => r.includes('tidak valid')), bad.join(' | '));

    const sun = await send(phone, '#hari 7');
    assert.ok(sun.some((r) => r.includes('Min')), sun.join(' | '));
    const user = await getPrisma().user.findUnique({ where: { phone } });
    const raw = user?.hariKerja;
    const days = Array.isArray(raw) ? raw : (JSON.parse(String(raw ?? '[]')) as number[]);
    assert.deepEqual(days, [0]);

    const ok = await send(phone, '#hari 1,2,3,4,5');
    assert.ok(ok.some((r) => r.includes('Sen')), ok.join(' | '));
  });

  test('#maxpengingat: tampil, reset, di luar jangkauan, sukses', async () => {
    const phone = await seedUser('user');
    assert.ok((await send(phone, '#maxpengingat'))[0]?.includes('Max pengingat'));
    assert.ok((await send(phone, '#maxpengingat reset'))[0]?.includes('default'));
    assert.ok((await send(phone, '#maxpengingat 11'))[0]?.includes('1–10'));
    await send(phone, '#maxpengingat 3');
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.maxFollowups, 3);
  });

  test('#nama: tampil, terlalu pendek, sukses', async () => {
    const phone = await seedUser('user', 'Nama Awal');
    assert.ok((await send(phone, '#nama'))[0]?.includes('Nama Awal'));
    assert.ok((await send(phone, '#nama A'))[0]?.includes('minimal 2'));
    await send(phone, '#nama Nama Baru');
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.name, 'Nama Baru');
  });

  test('#pause dan #resume mengubah isActive', async () => {
    const phone = await seedUser('user');
    await send(phone, '#pause');
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.isActive, false);
    await send(phone, '#resume');
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.isActive, true);
  });

  test('#riwayat: kosong dan berisi', async () => {
    const phone = await seedUser('user');
    assert.ok((await send(phone, '#riwayat'))[0]?.includes('Belum ada riwayat'));
    await db.confirmReminderCompletion(phone, 'absen_pagi', 'manual', '2026-05-01', '07:25');
    const rows = await send(phone, '#riwayat');
    assert.ok(rows.some((r) => r.includes('Riwayat Reminder')), rows.join(' | '));
    assert.ok(rows.some((r) => r.includes('2026-05-01')), rows.join(' | '));
  });

  test('#izin: daftar, validasi, overlap, rentang ..DD, sukses + notify admin', async () => {
    const admin = await seedUser('admin', 'Admin Izin');
    const phone = await seedUser('user', 'Pemohon');

    assert.ok((await send(phone, '#izin'))[0]?.includes('Belum ada izin'));
    await getPrisma().leaveRequest.create({
      data: {
        phone,
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        reason: 'Ada',
        status: 'approved',
      },
    });
    const listed = await send(phone, '#izin');
    assert.ok(listed.some((r) => r.includes('Riwayat Izin')), listed.join(' | '));

    assert.ok((await send(phone, '#izin 2026-08-10'))[0]?.includes('Alasan'));
    assert.ok((await send(phone, '#izin bukan-tanggal Sakit'))[0]?.includes('Format tanggal'));
    assert.ok((await send(phone, '#izin 2026-08-20..10 Sakit'))[0]?.includes('tidak boleh sebelum'));

    await getPrisma().leaveRequest.create({
      data: {
        phone,
        startDate: '2026-09-01',
        endDate: '2026-09-05',
        reason: 'Overlap uji',
        status: 'pending',
      },
    });
    assert.ok((await send(phone, '#izin 2026-09-03 Libur'))[0]?.includes('overlap'));

    const ok = await send(phone, '#izin 2026-11-01..05 Training');
    assert.ok(ok.some((r) => r.includes('terkirim')), ok.join(' | '));
    const pending = await getPrisma().leaveRequest.findMany({
      where: { phone, reason: 'Training', status: 'pending' },
    });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.startDate, '2026-11-01');
    assert.equal(pending[0]!.endDate, '2026-11-05');
    assert.ok(sendTextSpy.mock.calls.some(([to]) => to === admin));
  });

  test("#izin batal: daftar, nomor invalid, sukses", async () => {
    const phone = await seedUser('user');
    assert.ok((await send(phone, '#izin batal'))[0]?.includes('Tidak ada izin aktif'));
    await getPrisma().leaveRequest.create({
      data: {
        phone,
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        reason: 'Pending uji',
        status: 'pending',
      },
    });
    const list = await send(phone, '#izin batal');
    assert.ok(list.some((r) => r.includes('Pilih izin')), list.join(' | '));
    assert.ok((await send(phone, '#izin batal 9'))[0]?.includes('tidak valid'));
    await send(phone, '#izin batal 1');
    const row = await getPrisma().leaveRequest.findFirst({
      where: { phone, reason: 'Pending uji' },
    });
    assert.equal(row?.status, 'cancelled');
  });

  test('handleMessage mengabaikan grup, status broadcast, nomor tidak valid, dan body kosong', async () => {
    const replies: string[] = [];
    await handleMessage(fakeMsg('120363000@g.us', 'halo', replies));
    await handleMessage(fakeMsg('status@broadcast', 'halo', replies));
    await handleMessage(fakeMsg('not-a-phone@s.whatsapp.net', 'halo', replies));
    assert.deepEqual(replies, []);
    const phone = await seedUser('user');
    await handleMessage(fakeMsg(jid(phone), '', replies));
    assert.deepEqual(replies, []);
  });

  test('perintah tidak dikenal', async () => {
    const phone = await seedUser('user');
    const replies = await send(phone, '#tidakada');
    assert.ok(replies.some((r) => r.includes('belum tersedia')), replies.join(' | '));
  });

  test('teks bebas setelah daftar mengarah ke #help', async () => {
    const phone = await seedUser('user');
    const replies = await send(phone, 'halo saja');
    assert.ok(replies.some((r) => r.includes('#help')), replies.join(' | '));
  });

  test('#rekapmingguan membalas bahwa fitur belum ada', async () => {
    const phone = await seedUser('user');
    const replies = await send(phone, '#rekapmingguan');
    assert.ok(replies.some((r) => r.includes('rekap mingguan')), replies.join(' | '));
  });

  test('pendaftaran menolak nama lebih dari 80 karakter', async () => {
    const phone = trackPhone(waPhone());
    await userRepo.deleteUserCascade(getPrisma(), phone).catch(() => undefined);
    await send(phone, 'hai');
    const tooLong = await send(phone, 'A'.repeat(81));
    assert.ok(tooLong.some((r) => r.includes('tidak valid')), tooLong.join(' | '));
  });

  test('#setwaktu sore sukses', async () => {
    const phone = await seedUser('user');
    const ok = await send(phone, '#setwaktu sore 16:10');
    assert.ok(ok.some((r) => r.includes('16:10')), ok.join(' | '));
    const row = await getPrisma().reminderDefinition.findUnique({ where: { id: 'absen_sore' } });
    assert.equal(row?.time, '16:10');
  });

  test('#maxpengingat default sama dengan reset', async () => {
    const phone = await seedUser('user');
    await send(phone, '#maxpengingat 4');
    const replies = await send(phone, '#maxpengingat default');
    assert.ok(replies.some((r) => r.includes('default')), replies.join(' | '));
    const user = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(user?.maxFollowups, 1);
  });



  test('non-admin ditolak untuk semua perintah admin tanpa mutasi DB', async () => {
    const phone = await seedUser('user');
    const prisma = getPrisma();
    const before = {
      users: await prisma.user.count(),
      leaves: await prisma.leaveRequest.count(),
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
        audits: await prisma.adminAuditLog.count(),
      },
      before,
    );
  });

  test('rate limiting dan pengecualian 1–4, leave_ok_, pending reminder', async () => {
    const phone = await seedUser('user', 'Rate User');
    const admin = await seedUser('admin');
    for (let i = 0; i < defaults.RATE_LIMIT_MAX_MESSAGES; i += 1) {
      const replies = await send(phone, `ping-${i}`);
      assert.ok(!replies.some((r) => r.includes('Terlalu banyak')), replies.join(' | '));
    }
    const limited = await send(phone, 'ping-limit');
    assert.ok(limited.some((r) => r.includes('Terlalu banyak')), limited.join(' | '));

    for (const digit of ['1', '2', '3', '4'] as const) {
      const replies = await send(phone, digit);
      assert.ok(!replies.some((r) => r.includes('Terlalu banyak')), digit + ': ' + replies.join(' | '));
    }

    const requester = await seedUser('user', 'Leave Req');
    const leaveOk = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-10-10',
        endDate: '2026-10-11',
        reason: 'RL ok',
        status: 'pending',
      },
    });
    const leaveNo = await getPrisma().leaveRequest.create({
      data: {
        phone: requester,
        startDate: '2026-10-20',
        endDate: '2026-10-21',
        reason: 'RL no',
        status: 'pending',
      },
    });
    const leaveOkReplies = await send(admin, `leave_ok_${leaveOk.id}`);
    assert.ok(!leaveOkReplies.some((r) => r.includes('Terlalu banyak')), leaveOkReplies.join(' | '));
    const leaveNoReplies = await send(admin, `leave_no_${leaveNo.id}`);
    assert.ok(!leaveNoReplies.some((r) => r.includes('Terlalu banyak')), leaveNoReplies.join(' | '));

    await setPendingReminder(phone, 'absen_pagi');
    const afterPending = await send(phone, 'ping-after-pending');
    assert.ok(!afterPending.some((r) => r.includes('Terlalu banyak')), afterPending.join(' | '));
    await getPrisma().adminAuditLog.deleteMany({ where: { targetId: { in: [String(leaveOk.id), String(leaveNo.id)] } } });
  });
});