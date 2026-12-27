import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import * as db from '../../src/db/database';
import { configure, getCurrentDate, getCurrentDateTimeIso } from '../../src/config/time';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { handleMessage, type IncomingMessage } from '../../src/interfaces/whatsapp/message.controller';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import { dispatchDueFollowups } from '../../src/modules/reminder-delivery';
import { closeReminderQueue, getReminderQueue, _test as queueTest, type ReminderJobPayload } from '../../src/queues/reminder-queue';
import { wa } from '../../src/modules/whatsapp';
import { uniquePhone } from './support/real-deps';

const RUN = Date.now();
const phones: string[] = [];

function fakeIncoming(
  phone: string,
  body: string,
  quotedMessageId: string | null = null,
): { msg: IncomingMessage; replies: string[] } {
  const replies: string[] = [];
  const msg: IncomingMessage = {
    id: `in-pr-${RUN}-${Math.random().toString(36).slice(2, 8)}`,
    from: `${phone}@s.whatsapp.net`,
    body,
    type: 'text',
    selectedButtonId: null,
    selectedRowId: null,
    quotedMessageId,
    raw: {},
    getContact: async () => ({ number: phone, id: { user: phone } }),
    reply: async (text: string) => {
      replies.push(text);
      return {};
    },
  };
  return { msg, replies };
}

async function seedUser(name: string, verified: boolean): Promise<string> {
  const phone = uniquePhone();
  phones.push(phone);
  await db.upsertUser(phone, name, 'user');
  if (verified) {
    await db.promoteUserToVerified(phone);
  }
  return phone;
}

describe('Personal Reminders lifecycle — WhatsApp, Scheduler, Worker & Auto-Pause (integration)', () => {
  beforeAll(async () => {
    await db.connect();
  });

  afterEach(async () => {
    configure({});
    vi.restoreAllMocks();
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await prisma.rateLimit.deleteMany({ where: { phone } });
      await prisma.flowState.deleteMany({ where: { phone } });
      await prisma.pendingReminderContext.deleteMany({ where: { phone } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.reminderDelivery.deleteMany({ where: { phone } });
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.reminderDefinition.deleteMany({ where: { ownerPhone: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.personalReminders.' } } });
    operationalSettings.invalidateLocal();
    const q = getReminderQueue();
    await q.obliterate({ force: true }).catch(() => undefined);
  });

  afterAll(async () => {
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('gates #ingatkan to Verified contacts and respects personalReminders.enabled toggle', async () => {
    const sendSpy = vi.spyOn(wa, 'sendMessage').mockResolvedValue({ key: { id: 'vcard-1' } } as never);

    // 1. Cold contact trying #ingatkan gets guidance and does NOT create a reminder
    const coldPhone = await seedUser('Pegawai Cold', false);
    const coldAttempt = fakeIncoming(coldPhone, '#ingatkan 14:30 Cek dokumen rahasia');
    await handleMessage(coldAttempt.msg);
    assert.ok(coldAttempt.replies.some((r) => r.includes('Verified contact')), `Expected verification guidance, got: ${coldAttempt.replies.join(' | ')}`);
    assert.equal((await db.listPersonalRemindersByOwner(coldPhone)).length, 0);
    assert.ok(sendSpy.mock.calls.length >= 1, 'Expected official vCard send on cold contact verification');

    // 2. When personalReminders.enabled = false, even Verified contact is blocked with clear guidance
    await operationalSettings.update({ 'personalReminders.enabled': false });
    const verifiedPhone = await seedUser('Pegawai Verified', true);
    const disabledAttempt = fakeIncoming(verifiedPhone, '#ingatkan 14:30 Cek laporan');
    await handleMessage(disabledAttempt.msg);
    assert.ok(disabledAttempt.replies.some((r) => r.toLowerCase().includes('dinonaktifkan')));
    assert.equal((await db.listPersonalRemindersByOwner(verifiedPhone)).length, 0);
  });

  test('supports interactive #ingatkan wizard (cancellable via batal), single-line shortcut, #ingatanku, #hapus, and 4-group #help', async () => {
    const phone = await seedUser('Pegawai Interaktif', true);

    // 1. Streamlined 4-group #help
    const help = fakeIncoming(phone, '#help');
    await handleMessage(help.msg);
    const helpText = help.replies.join('\n');
    assert.ok(helpText.includes('Konfirmasi Pengingat'));
    assert.ok(helpText.includes('#cuti') && helpText.includes('#aktif'));
    assert.ok(helpText.includes('#ingatkan') && helpText.includes('#ingatanku') && helpText.includes('#hapus'));
    assert.ok(helpText.includes('#jadwal') && helpText.includes('#help'));

    // 2. Interactive flow cancelled with `batal`
    const start1 = fakeIncoming(phone, '#ingatkan');
    await handleMessage(start1.msg);
    assert.ok(start1.replies[0]?.includes('Langkah 1/3'));
    const cancel1 = fakeIncoming(phone, 'batal');
    await handleMessage(cancel1.msg);
    assert.ok(cancel1.replies[0]?.toLowerCase().includes('dibatalkan'));
    assert.equal(await db.getFlowState(phone), null);

    // 3. Interactive flow completed (message -> schedule -> time)
    await handleMessage(fakeIncoming(phone, '#ingatkan').msg);
    const step1 = fakeIncoming(phone, 'Review draft laporan kinerja');
    await handleMessage(step1.msg);
    assert.ok(step1.replies[0]?.includes('Langkah 2/3'));

    const step2 = fakeIncoming(phone, 'senin,rabu');
    await handleMessage(step2.msg);
    assert.ok(step2.replies[0]?.includes('Langkah 3/3'));

    const step3 = fakeIncoming(phone, '09:45');
    await handleMessage(step3.msg);
    assert.ok(step3.replies[0]?.includes('Konfirmasi Pengingat Pribadi'));
    const confirm3 = fakeIncoming(phone, 'ya');
    await handleMessage(confirm3.msg);
    assert.ok(confirm3.replies[0]?.includes('Pengingat Pribadi Tersimpan'));

    // 4. Single-line shortcut (monthly) -> requires explicit confirmation for single bot
    const shortcut = fakeIncoming(phone, '#ingatkan bulanan 15 10:15 Kirim SPJ bulanan');
    await handleMessage(shortcut.msg);
    assert.ok(shortcut.replies[0]?.includes('Konfirmasi Pengingat Pribadi'));
    const shortcutConfirm = fakeIncoming(phone, 'ya');
    await handleMessage(shortcutConfirm.msg);
    assert.ok(shortcutConfirm.replies[0]?.includes('Pengingat Pribadi Tersimpan'));

    // Clear rate-limit entries before continuing the same-second multi-step test.
    await getPrisma().rateLimit.deleteMany({ where: { phone } });

    // 5. #ingatanku lists both personal reminders
    const listReq = fakeIncoming(phone, '#ingatanku');
    await handleMessage(listReq.msg);
    const listText = listReq.replies.join('\n');
    assert.ok(listText.includes('Review draft laporan kinerja'));
    assert.ok(listText.includes('Kirim SPJ bulanan'));

    // 6. #hapus 1 deletes the first personal reminder (and cannot delete another user's reminder)
    const otherPhone = await seedUser('Pegawai Lain', true);
    const allMine = await db.listPersonalRemindersByOwner(phone);
    assert.equal(allMine.length, 2);

    const otherHapus = fakeIncoming(otherPhone, `#hapus ${allMine[0]!.id}`);
    await handleMessage(otherHapus.msg);
    assert.equal((await db.listPersonalRemindersByOwner(phone)).length, 2);

    const hapus1 = fakeIncoming(phone, '#hapus 1');
    await handleMessage(hapus1.msg);
    assert.ok(hapus1.replies[0]?.toLowerCase().includes('dihapus'));
    const remaining = await db.listPersonalRemindersByOwner(phone);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.title, 'Kirim SPJ bulanan');
  });

  test('enforces active quota from Settings and resets unansweredStreak on natural reply confirmation', async () => {
    await operationalSettings.update({
      'personalReminders.maxActivePerUser': 2,
      'personalReminders.maxFollowups': 2,
    });
    const phone = await seedUser('Pegawai Kuota', true);

    await handleMessage(fakeIncoming(phone, '#ingatkan 11:00 Tugas satu').msg);
    await handleMessage(fakeIncoming(phone, 'ya').msg);
    await handleMessage(fakeIncoming(phone, '#ingatkan 12:00 Tugas dua').msg);
    await handleMessage(fakeIncoming(phone, 'ya').msg);

    const third = fakeIncoming(phone, '#ingatkan 13:00 Tugas tiga');
    await handleMessage(third.msg);
    assert.ok(third.replies[0]?.toLowerCase().includes('kuota'));
    const mine = await db.listPersonalRemindersByOwner(phone);
    assert.equal(mine.length, 2);
    assert.equal(mine[0]!.maxFollowups, 2);

    // Simulate unansweredStreak = 2, then confirm via natural reply -> resets streak to 0
    await db.incrementPersonalReminderStreak(mine[0]!.id);
    await db.incrementPersonalReminderStreak(mine[0]!.id);
    assert.equal((await db.getReminderDefinitionById(mine[0]!.id))?.unansweredStreak, 2);

    await db.setPendingReminderContext(phone, mine[0]!.id, getCurrentDate(), 'wa-personal-msg-1');
    const ack = fakeIncoming(phone, 'siap sudah');
    await handleMessage(ack.msg);
    assert.equal((await db.getReminderDefinitionById(mine[0]!.id))?.unansweredStreak, 0);
  });

  test('auto-pauses personal reminder after consecutive unanswered cycles, sends one-time notice, and recovers via #aktif / #ingatanku', async () => {
    await operationalSettings.update({
      'personalReminders.unansweredAutoPauseThreshold': 3,
      'personalReminders.maxFollowups': 0,
    });
    const phone = await seedUser('Pegawai Unanswered', true);
    const createdReq = fakeIncoming(phone, '#ingatkan senin,selasa,rabu,kamis,jumat 08:30 Cek dashboard harian');
    await handleMessage(createdReq.msg);
    await handleMessage(fakeIncoming(phone, 'ya').msg);
    const [personal] = await db.listPersonalRemindersByOwner(phone);
    assert.ok(personal);

    const sentMessages: Array<{ to: string; text: string }> = [];
    vi.spyOn(wa, 'getIsReady').mockReturnValue(true);
    vi.spyOn(wa, 'sendMessage').mockImplementation(async (to: string, content: unknown) => {
      sentMessages.push({ to, text: typeof content === 'string' ? content : JSON.stringify(content) });
      return { key: { id: `wa-${sentMessages.length}` } } as never;
    });

    // Simulate 3 consecutive unanswered occurrences via worker + dispatchDueFollowups
    const dates = ['2026-12-21', '2026-12-22', '2026-12-23'];
    for (const date of dates) {
      configure({ date, time: '08:30' });
      await queueTest.processReminderJob({
        id: `job-${date}`,
        data: {
          kind: 'initial',
          phone,
          reminderId: personal.id,
          name: 'Pegawai Unanswered',
          maxFollowups: 0,
          date,
          expiresAtMs: Date.now() + 600_000,
        },
      } as never);

      // Advance past the unanswered grace window and run dispatchDueFollowups
      const afterGrace = new Date(new Date(getCurrentDateTimeIso()).getTime() + 20 * 60_000).toISOString();
      await dispatchDueFollowups(afterGrace);
    }

    const afterThird = await db.getReminderDefinitionById(personal.id);
    assert.equal(afterThird?.unansweredStreak, 3);
    assert.equal(afterThird?.isActive, false);
    assert.ok(afterThird?.autoPausedAt instanceof Date);

    // Verify a one-time auto-pause notice job was enqueued and processes cleanly
    const q = getReminderQueue();
    const waiting = await q.getJobs(['waiting', 'delayed', 'prioritized']);
    const noticeJob = waiting.find((j) => j.data.kind === 'personal_autopause_notice');
    assert.ok(noticeJob, 'Expected personal_autopause_notice job to be enqueued');

    sentMessages.length = 0;
    await queueTest.processReminderJob(noticeJob as never);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0]!.to, phone);
    assert.ok(sentMessages[0]!.text.includes('Dijeda Otomatis'));
    assert.ok(sentMessages[0]!.text.includes('#ingatanku'));

    // #ingatanku shows the auto-paused status
    const listReq = fakeIncoming(phone, '#ingatanku');
    await handleMessage(listReq.msg);
    assert.ok(listReq.replies[0]?.includes('Dijeda otomatis'));

    // #aktif re-enables the auto-paused personal reminder and resets streak
    const aktifReq = fakeIncoming(phone, '#aktif');
    await handleMessage(aktifReq.msg);
    assert.ok(aktifReq.replies[0]?.includes('diaktifkan kembali'));
    const recovered = await db.getReminderDefinitionById(personal.id);
    assert.equal(recovered?.isActive, true);
    assert.equal(recovered?.autoPausedAt, null);
    assert.equal(recovered?.unansweredStreak, 0);
  });

  test('recurring personal reminders respect active #cuti Mute window while new once personal reminders still fire', async () => {
    // Pin to Monday 2026-12-21 at 09:00 WITA
    configure({ date: '2026-12-21', time: '09:00' });
    const phone = await seedUser('Pegawai Cuti', true);

    // Employee activates a Mute window for today
    await handleMessage(fakeIncoming(phone, '#cuti').msg);

    // Create both a recurring (weekly Monday) and a `once` personal reminder at 09:15
    await handleMessage(fakeIncoming(phone, '#ingatkan senin 09:15 Cek rutin mingguan').msg);
    await handleMessage(fakeIncoming(phone, 'ya').msg);
    await handleMessage(fakeIncoming(phone, '#ingatkan 2026-12-21 09:15 Kirim berkas penting').msg);
    await handleMessage(fakeIncoming(phone, 'ya').msg);

    const mine = await db.listPersonalRemindersByOwner(phone);
    const recurring = mine.find((r) => r.scheduleType === 'weekly');
    const once = mine.find((r) => r.scheduleType === 'once');
    assert.ok(recurring && once);
    assert.equal(recurring.respectMute, true);
    assert.equal(once.respectMute, false);

    // Dispatch at 09:15 while muted
    configure({ date: '2026-12-21', time: '09:15' });
    await schedulerTest.dispatchRemindersForMinute('09:15');

    const deliveries = await getPrisma().reminderDelivery.findMany({
      where: { phone, date: '2026-12-21' },
    });
    const deliveredIds = deliveries.map((d) => d.reminderId);
    assert.ok(!deliveredIds.includes(recurring.id), 'Recurring personal reminder must be muted during #cuti');
    assert.ok(deliveredIds.includes(once.id), 'Explicit once personal reminder must still fire during #cuti');
  });

  test('admin WhatsApp commands cannot list, test, edit, overwrite, or toggle employee personal reminders', async () => {
    const ownerPhone = await seedUser('Pegawai Rahasia', true);
    const adminPhone = uniquePhone();
    phones.push(adminPhone);
    await db.upsertUser(adminPhone, 'Admin WA', 'admin');
    await db.promoteUserToVerified(adminPhone);

    const secretText = 'Jadwal konsultasi medis rahasia';
    await handleMessage(fakeIncoming(ownerPhone, `#ingatkan 15:30 ${secretText}`).msg);
    await handleMessage(fakeIncoming(ownerPhone, 'ya').msg);
    const [personal] = await db.listPersonalRemindersByOwner(ownerPhone);
    assert.ok(personal);

    // #reminderlist excludes personal reminders completely
    const listReq = fakeIncoming(adminPhone, '#reminderlist');
    await handleMessage(listReq.msg);
    assert.ok(!listReq.replies.join('\n').includes(personal.id));
    assert.ok(!listReq.replies.join('\n').includes(secretText));

    // #test and #remindertest reject personal reminders without enqueueing
    const testReq = fakeIncoming(adminPhone, `#test ${personal.id}`);
    await handleMessage(testReq.msg);
    assert.ok(testReq.replies[0]?.includes('read-only'));

    const remTestReq = fakeIncoming(adminPhone, `#remindertest ${personal.id}`);
    await handleMessage(remTestReq.msg);
    assert.ok(remTestReq.replies[0]?.includes('read-only'));

    // #reminderedit rejects personal reminders
    const editReq = fakeIncoming(
      adminPhone,
      `#reminderedit ${personal.id}|Diubah|09:00|1,2,3|Teks baru`,
    );
    await handleMessage(editReq.msg);
    assert.ok(editReq.replies[0]?.includes('read-only'));

    // #reminderadd with colliding personal ID rejects overwrite
    const addReq = fakeIncoming(
      adminPhone,
      `#reminderadd ${personal.id}|Ditumpuk|09:00|1,2,3|Teks baru`,
    );
    await handleMessage(addReq.msg);
    assert.ok(addReq.replies[0]?.includes('read-only'));

    // #reminderoff and #reminderon reject personal reminders
    const offReq = fakeIncoming(adminPhone, `#reminderoff ${personal.id}`);
    await handleMessage(offReq.msg);
    assert.ok(offReq.replies[0]?.includes('read-only'));

    const onReq = fakeIncoming(adminPhone, `#reminderon ${personal.id}`);
    await handleMessage(onReq.msg);
    assert.ok(onReq.replies[0]?.includes('read-only'));

    // Personal reminder remains intact and active
    const unchanged = await db.getReminderDefinitionById(personal.id);
    assert.equal(unchanged?.scope, 'personal');
    assert.equal(unchanged?.isActive, true);
    assert.equal(unchanged?.title, personal.title);
  });
});
