import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.MENARA_BASE_URL = 'http://menara.test';
  process.env.MENARA_API_KEY = 'test-key';
});

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import * as db from '../../src/db/database';
import { getCurrentDate } from '../../src/config/time';
import { _test as waTest } from '../../src/modules/whatsapp';
import { baileysMessaging } from '../../src/adapters/messaging/baileys.adapter';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { addDaysIso } from '../../src/services/mute-window.service';
import { runMenaraIncremental, runMenaraSnapshot } from '../../src/services/menara-sync.service';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import { closeReminderQueue, getReminderQueue } from '../../src/queues/reminder-queue';

const phones: string[] = [];
const menaraIds: string[] = [];
const extraReminderIds: string[] = [];
let seq = 0;

function waPhone(): string {
  seq += 1;
  return `62895${String(Date.now()).slice(-5)}${String(seq).padStart(3, '0')}`;
}

function fakeMsg(from: string, body: string, replies: string[]): IncomingMessage {
  return {
    id: `mute-${Date.now()}-${Math.random()}`,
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

async function send(phone: string, body: string): Promise<string[]> {
  const replies: string[] = [];
  await handleMessage(fakeMsg(`${phone}@s.whatsapp.net`, body, replies));
  return replies;
}

async function seedVerifiedUser(role: 'admin' | 'user', name = 'Mute User'): Promise<string> {
  const phone = waPhone();
  phones.push(phone);
  await userRepo.upsertUserRow(getPrisma(), phone, name, role);
  await userRepo.promoteUserToVerified(getPrisma(), phone);
  return phone;
}

describe('Mute window lifecycle (T5 integration)', () => {
  let sendTextSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-mute-test' } }));
    sendTextSpy = vi.spyOn(baileysMessaging, 'sendText').mockResolvedValue({ key: { id: 'spy' } } as never);
  });

  afterEach(async () => {
    sendTextSpy.mockClear();
    vi.unstubAllGlobals();
    const prisma = getPrisma();
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.' } } });
    operationalSettings.invalidateLocal();
    for (const id of extraReminderIds.splice(0)) {
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey: { startsWith: `${phone}|` } } });
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await userRepo.deleteUserCascade(prisma, phone).catch(() => undefined);
    }
    for (const id of menaraIds.splice(0)) {
      await prisma.menaraPegawai.deleteMany({ where: { id } });
    }
    await prisma.setting.deleteMany({ where: { key: 'menara_sync_cursor' } });
  });

  afterAll(async () => {
    sendTextSpy.mockRestore();
    waTest.setSendMessageOverride(null);
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('0-arg #cuti (and aliases #izin, #jeda) stops active Follow-ups, mutes today only, sends no admin WhatsApp spam', async () => {
    const admin = await seedVerifiedUser('admin', 'Admin Mute');
    const today = getCurrentDate();
    const prisma = getPrisma();

    for (const cmd of ['#cuti', '#izin', '#jeda'] as const) {
      const phone = await seedVerifiedUser('user', `User ${cmd}`);
      await prisma.autoResendState.create({
        data: {
          phone,
          date: today,
          reminderId: 'absen_pagi',
          followupCount: 1,
          maxFollowups: 3,
          nextRunAt: `${today}T08:00:00.000Z`,
          name: `User ${cmd}`,
          reminderTitle: 'Absen Pagi',
        },
      });

      const replies = await send(phone, cmd);
      const replyText = replies.join('\n');

      // Active follow-up stopped immediately
      assert.equal(await prisma.autoResendState.count({ where: { phone, date: today } }), 0, cmd);

      // Today-only approved self_service mute window created
      const mutes = await prisma.leaveRequest.findMany({ where: { phone } });
      assert.equal(mutes.length, 1, cmd);
      assert.equal(mutes[0]!.startDate, today);
      assert.equal(mutes[0]!.endDate, today);
      assert.equal(mutes[0]!.status, 'approved');
      assert.equal(mutes[0]!.source, 'self_service');

      // Reply contains concise extension examples and #aktif
      assert.ok(replyText.includes('#cuti 3h'), replyText);
      assert.ok(replyText.includes('#cuti jumat'), replyText);
      assert.ok(replyText.includes('#cuti 24-12'), replyText);
      assert.ok(replyText.includes('#aktif'), replyText);
    }

    // Zero admin WhatsApp approval spam in default auto_approve mode
    assert.equal(
      sendTextSpy.mock.calls.some(([to]) => to === admin),
      false,
      'must not spam admin WhatsApp in auto_approve mode',
    );
  });

  test('#cuti with duration/date args extends cleanly, enforces max mute days cap, and respects admin_approval mode', async () => {
    const admin = await seedVerifiedUser('admin', 'Admin Policy');
    const phone = await seedVerifiedUser('user', 'Duration User');
    const today = getCurrentDate();
    const prisma = getPrisma();

    // First 0-arg #cuti, then extend with #cuti 3h Dinas luar
    await send(phone, '#cuti');
    const extendReplies = await send(phone, '#cuti 3h Dinas luar');
    assert.ok(extendReplies.join('\n').includes(addDaysIso(today, 2)), extendReplies.join('\n'));

    const active = await prisma.leaveRequest.findMany({ where: { phone, status: 'approved' } });
    assert.equal(active.length, 1);
    assert.equal(active[0]!.startDate, today);
    assert.equal(active[0]!.endDate, addDaysIso(today, 2));
    assert.equal(active[0]!.reason, 'Dinas luar');
    assert.equal(active[0]!.source, 'self_service');

    // Enforce default 14-day cap
    const overCap = await send(phone, '#cuti 15h');
    assert.ok(overCap.join('\n').includes('14'), overCap.join('\n'));

    // Switch to admin_approval mode & lower cap to 5 days via live Operational Settings
    await operationalSettings.update({
      'schedules.muteApprovalPolicy': 'admin_approval',
      'schedules.maxSelfServiceMuteDays': 5,
    });

    const overCustomCap = await send(phone, '#cuti 6h');
    assert.ok(overCustomCap.join('\n').includes('5'), overCustomCap.join('\n'));

    const phone2 = await seedVerifiedUser('user', 'Approval User');
    await prisma.autoResendState.create({
      data: {
        phone: phone2,
        date: today,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${today}T08:00:00.000Z`,
        name: 'Approval User',
        reminderTitle: 'Absen Pagi',
      },
    });

    const pendingReplies = await send(phone2, '#cuti 2 hari Sakit');
    assert.ok(pendingReplies.join('\n').includes('admin'), pendingReplies.join('\n'));
    // Follow-up still stopped immediately even in admin_approval mode
    assert.equal(await prisma.autoResendState.count({ where: { phone: phone2, date: today } }), 0);
    const pendingRows = await prisma.leaveRequest.findMany({ where: { phone: phone2, status: 'pending' } });
    assert.equal(pendingRows.length, 1);
    assert.equal(pendingRows[0]!.source, 'self_service');
    assert.ok(
      sendTextSpy.mock.calls.some(([to, text]) => to === admin && String(text).includes(`leave_ok_${pendingRows[0]!.id}`)),
      'should notify admin with leave_ok_<id> in admin_approval mode',
    );
  });

  test('#pause maps to time-bounded #cuti (not indefinite isActive=false), and #aktif/#resume/#on ends self_service mute', async () => {
    const phone = await seedVerifiedUser('user', 'Pause User');
    const today = getCurrentDate();
    const prisma = getPrisma();

    const pauseReplies = await send(phone, '#pause');
    assert.ok(pauseReplies.join('\n').includes('#cuti'), pauseReplies.join('\n'));
    const userAfterPause = await prisma.user.findUnique({ where: { phone } });
    assert.equal(userAfterPause?.isActive, true, '#pause must not indefinitely disable isActive');

    const mutesAfterPause = await prisma.leaveRequest.findMany({ where: { phone, status: 'approved' } });
    assert.equal(mutesAfterPause.length, 1);
    assert.equal(mutesAfterPause[0]!.startDate, today);
    assert.equal(mutesAfterPause[0]!.endDate, today);
    assert.equal(mutesAfterPause[0]!.source, 'self_service');

    // #aktif immediately ends the active self_service mute window
    const aktifReplies = await send(phone, '#aktif');
    assert.ok(aktifReplies.join('\n').includes('aktif'), aktifReplies.join('\n'));
    assert.equal(await prisma.leaveRequest.count({ where: { phone, status: 'approved' } }), 0);

    // #resume and #on also act as aliases for #aktif
    for (const alias of ['#resume', '#on'] as const) {
      await send(phone, '#cuti 2h');
      assert.equal(await prisma.leaveRequest.count({ where: { phone, status: 'approved' } }), 1);
      await send(phone, alias);
      assert.equal(await prisma.leaveRequest.count({ where: { phone, status: 'approved' } }), 0, alias);
    }
  });

  test('Menara sync creates menara_sync mute on non-AKTIF (CUTI) and lifts it when returning to AKTIF', async () => {
    const prisma = getPrisma();
    const stamp = String(Date.now()).slice(-7);
    const pegawaiId = `menara-mute-${stamp}`;
    const phone = `62894${stamp}1`;
    menaraIds.push(pegawaiId);
    phones.push(phone);

    const makePegawai = (status: string) => ({
      id: pegawaiId,
      nip: `199201012018031001`,
      namaLengkap: 'Pegawai Cuti Menara',
      jabatan: 'Statistisi',
      unitKerja: { id: 'u1', code: '6500', kodeBps: '6500', name: 'BPS' },
      nomorHp: `0894${stamp}1`,
      status,
      deleted: false,
      updatedAt: new Date().toISOString(),
    });

    let changes: Array<{ cursor: string; action: string; pegawai: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/snapshot')) {
          return new Response(
            JSON.stringify({
              success: true,
              data: [makePegawai('AKTIF')],
              snapshotCursor: '500',
              nextAfterId: null,
              hasMore: false,
            }),
            { status: 200 },
          );
        }
        const since = BigInt(url.searchParams.get('since') ?? '0');
        const page = changes.filter((c) => BigInt(c.cursor) > since);
        return new Response(
          JSON.stringify({
            success: true,
            data: page,
            nextCursor: page.at(-1)?.cursor ?? String(since),
            hasMore: false,
          }),
          { status: 200 },
        );
      }),
    );

    await runMenaraSnapshot({ dryRun: false });
    await userRepo.promoteUserToVerified(prisma, phone);

    // Seed an active follow-up before Menara switches status to CUTI
    const today = getCurrentDate();
    await prisma.autoResendState.create({
      data: {
        phone,
        date: today,
        reminderId: 'absen_pagi',
        followupCount: 0,
        maxFollowups: 3,
        nextRunAt: `${today}T08:00:00.000Z`,
        name: 'Pegawai Cuti Menara',
        reminderTitle: 'Absen Pagi',
      },
    });

    // Transition to CUTI in Menara
    changes = [{ cursor: '501', action: 'UPSERT', pegawai: makePegawai('CUTI') }];
    await runMenaraIncremental();

    const userOnCuti = await prisma.user.findUniqueOrThrow({ where: { phone } });
    assert.equal(userOnCuti.isActive, false);
    const menaraMutes = await prisma.leaveRequest.findMany({
      where: { phone, source: 'menara_sync', status: 'approved' },
    });
    assert.equal(menaraMutes.length, 1);
    assert.ok(menaraMutes[0]!.reason.includes('CUTI'));
    assert.equal(await prisma.autoResendState.count({ where: { phone } }), 0);

    // #aktif cannot override a Menara-driven mute
    const aktifWhileMenara = await send(phone, '#aktif');
    assert.ok(aktifWhileMenara.join('\n').includes('Menara'), aktifWhileMenara.join('\n'));
    assert.equal(
      await prisma.leaveRequest.count({ where: { phone, source: 'menara_sync', status: 'approved' } }),
      1,
    );

    // Return to AKTIF in Menara -> lifts mute & reactivates user
    changes = [
      { cursor: '501', action: 'UPSERT', pegawai: makePegawai('CUTI') },
      { cursor: '502', action: 'UPSERT', pegawai: makePegawai('AKTIF') },
    ];
    await runMenaraIncremental();

    const userBack = await prisma.user.findUniqueOrThrow({ where: { phone } });
    assert.equal(userBack.isActive, true);
    assert.equal(
      await prisma.leaveRequest.count({ where: { phone, source: 'menara_sync', status: 'approved' } }),
      0,
    );
  });

  test('Scheduler skips verified user during active Mute window and resumes automatically after endDate', async () => {
    const prisma = getPrisma();
    const phone = await seedVerifiedUser('user', 'Scheduler Mute User');
    const today = getCurrentDate();
    const yesterday = addDaysIso(today, -1);
    const reminderId = `mute_sched_${Date.now()}`;
    extraReminderIds.push(reminderId);

    // Ensure user works all 7 days and reminder runs every day at 09:42
    await prisma.user.update({
      where: { phone },
      data: { hariKerja: [0, 1, 2, 3, 4, 5, 6] },
    });
    await db.upsertReminderDefinition({
      id: reminderId,
      title: 'Uji Mute Scheduler',
      time: '09:42',
      days: JSON.stringify([0, 1, 2, 3, 4, 5, 6]),
      messageTemplate: 'Halo {name}',
      target: 'custom',
      maxFollowups: 0,
      isActive: true,
    });
    await prisma.reminderParticipant.create({ data: { reminderId, phone } });

    // Case 1: Active mute covering today -> skipped
    await db.addLeaveRequest(phone, today, today, 'Cuti hari ini', 'approved', 'self_service');
    await schedulerTest.dispatchRemindersForMinute('09:42');
    assert.equal(
      await prisma.reminderDelivery.count({ where: { phone, reminderId, date: today } }),
      0,
      'must skip reminder during active Mute window',
    );

    // Case 2: Mute ended yesterday (today === endDate + 1) -> resumes automatically with no manual action
    await prisma.leaveRequest.updateMany({
      where: { phone },
      data: { startDate: yesterday, endDate: yesterday },
    });
    await schedulerTest.dispatchRemindersForMinute('09:42');
    assert.equal(
      await prisma.reminderDelivery.count({ where: { phone, reminderId, date: today } }),
      1,
      'must automatically resume reminder on endDate + 1',
    );

    // Clean up queued job
    await getReminderQueue().remove(`initial|${phone}|${reminderId}|${today}`).catch(() => undefined);
  });
});
