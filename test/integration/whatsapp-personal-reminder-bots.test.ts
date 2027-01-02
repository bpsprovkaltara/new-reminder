import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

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
import * as db from '../../src/db/database';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_pers_b_${RUN}`;
const BOT_B_PHONE = `62871${String(RUN).slice(-8)}`;
const BOT_OFF_ID = `bot_pers_off_${RUN}`;

function makeMsg(phone: string, body: string, botId: string) {
  const replies: string[] = [];
  return {
    replies,
    msg: {
      from: `${phone}@s.whatsapp.net`,
      body,
      botId,
      reply: async (text: string) => {
        replies.push(text);
        return null;
      },
    },
  };
}

describe('#125 personal reminder bot selection and cross-chat management (integration)', () => {
  const createdPhones: string[] = [];

  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Pribadi B',
        sessionId: `session_pers_b_${RUN}`,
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
        name: 'Bot Pribadi Off',
        sessionId: `session_pers_off_${RUN}`,
        phone: `62872${String(RUN).slice(-8)}`,
        status: 'disabled',
        pairedAt: new Date(),
      },
      update: { status: 'disabled' },
    });
  });

  afterEach(async () => {
    configure({});
    waTest.multiBot.disable();
    const prisma = getPrisma();
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'active' } }).catch(() => {});
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.personalReminders.' } } });
    operationalSettings.invalidateLocal();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await prisma.flowState.deleteMany({ where: { phone } });
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.reminderDefinition.deleteMany({ where: { ownerPhone: phone } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: { in: [BOT_B_ID, BOT_OFF_ID] } } });
  });

  test('handles zero, one, and several choices (with Sedang terputus), wrong-chat isolation, concurrent last-slot quota race, cross-chat list/delete/mute/resume, and disabled-bot management', async () => {
    const prisma = getPrisma();
    const emp = uniquePhone();
    const otherEmp = uniquePhone();
    createdPhones.push(emp, otherEmp);

    await prisma.user.createMany({
      data: [
        { phone: emp, name: 'Pegawai MultiBot', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: otherEmp, name: 'Pegawai Lain', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await db.promoteUserToVerified(emp, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(otherEmp, DEFAULT_BOT_ID);

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_pers_b_${RUN}`, phone: BOT_B_PHONE, isReady: false });

    // 1. Single eligible bot (A only, since emp is not verified on B and BOT_OFF is disabled):
    //    one-line #ingatkan requires explicit confirmation and saves nothing before 'ya'.
    const oneLineSingle = makeMsg(emp, '#ingatkan 11:00 Cek absen', DEFAULT_BOT_ID);
    await handleMessage(oneLineSingle.msg);
    assert.ok(oneLineSingle.replies[0]?.includes('Konfirmasi Pengingat Pribadi'));
    assert.equal((await db.listPersonalRemindersByOwner(emp)).length, 0);

    // Reply 'ya' in Bot B cannot complete draft opened in Bot A!
    await db.promoteUserToVerified(emp, BOT_B_ID);
    const wrongChatConfirm = makeMsg(emp, 'ya', BOT_B_ID);
    await handleMessage(wrongChatConfirm.msg);
    assert.equal((await db.listPersonalRemindersByOwner(emp)).length, 0, 'reply in wrong chat must not confirm draft');

    // Confirm in originating chat A -> saved on A.
    const okConfirmA = makeMsg(emp, 'ya', DEFAULT_BOT_ID);
    await handleMessage(okConfirmA.msg);
    assert.ok(okConfirmA.replies[0]?.includes('Pengingat Pribadi Tersimpan'));
    const afterOne = await db.listPersonalRemindersByOwner(emp);
    assert.equal(afterOne.length, 1);
    assert.equal(afterOne[0]!.botId, DEFAULT_BOT_ID);

    // 2. Multiple eligible bots (A connected + B disconnected): guided flow in A shows both and marks B "Sedang terputus"!
    await handleMessage(makeMsg(emp, '#ingatkan', DEFAULT_BOT_ID).msg);
    await handleMessage(makeMsg(emp, 'Kirim berkas lewat B', DEFAULT_BOT_ID).msg);
    await handleMessage(makeMsg(emp, 'besok', DEFAULT_BOT_ID).msg);
    const stepTime = makeMsg(emp, '10:00', DEFAULT_BOT_ID);
    await handleMessage(stepTime.msg);
    const promptText = stepTime.replies[0] ?? '';
    assert.ok(promptText.includes('Pilih Bot Pengirim'));
    assert.ok(promptText.includes('Bot Pribadi B') && promptText.includes('Sedang terputus'), `expected disconnected label, got: ${promptText}`);
    assert.ok(!promptText.includes('Bot Pribadi Off'), 'disabled bot must not be offered');

    // Pick Bot B (option 2) from chat A -> saved with botId = BOT_B_ID!
    const pickB = makeMsg(emp, '2', DEFAULT_BOT_ID);
    await handleMessage(pickB.msg);
    assert.ok(pickB.replies[0]?.includes('Pengingat Pribadi Tersimpan'));
    const afterTwo = await db.listPersonalRemindersByOwner(emp);
    assert.equal(afterTwo.length, 2);
    const remOnB = afterTwo.find((r) => r.title.includes('Kirim berkas lewat B'));
    assert.equal(remOnB?.botId, BOT_B_ID);

    // 3. Concurrent drafts on A & B racing for the LAST quota slot (maxActivePerUser = 3, currently 2 active):
    await prisma.rateLimit.deleteMany({ where: { phone: emp } });
    await operationalSettings.update({ 'personalReminders.maxActivePerUser': 3 });
    const draftA = makeMsg(emp, '#ingatkan 14:00 Draft dari A', DEFAULT_BOT_ID);
    const draftB = makeMsg(emp, '#ingatkan 15:00 Draft dari B', BOT_B_ID);
    await Promise.all([handleMessage(draftA.msg), handleMessage(draftB.msg)]);
    assert.ok(draftA.replies[0]?.includes('Pilih Bot Pengirim'));
    assert.ok(draftB.replies[0]?.includes('Pilih Bot Pengirim'));

    const raceConfirmA = makeMsg(emp, '1', DEFAULT_BOT_ID);
    const raceConfirmB = makeMsg(emp, '2', BOT_B_ID);
    await Promise.all([handleMessage(raceConfirmA.msg), handleMessage(raceConfirmB.msg)]);

    const afterRace = await db.listPersonalRemindersByOwner(emp);
    assert.equal(afterRace.length, 3, 'quota race must admit at most 1 of the 2 competing confirmations');
    const allRaceReplies = [...raceConfirmA.replies, ...raceConfirmB.replies].join('\n');
    assert.ok(allRaceReplies.includes('Pengingat Pribadi Tersimpan'));
    assert.ok(allRaceReplies.toLowerCase().includes('kuota'));

    // 4. Disable Bot B -> #ingatanku from chat A lists all reminders across bots & identifies disabled Bot B;
    //    #hapus works across bots for owner (even disabled B), and rejects another owner's attempt!
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'disabled' } });
    const listFromA = makeMsg(emp, '#ingatanku', DEFAULT_BOT_ID);
    await handleMessage(listFromA.msg);
    const listText = listFromA.replies[0] ?? '';
    assert.ok(listText.includes('Bot Pribadi B') && listText.includes('nonaktif'), `expected disabled sender label, got: ${listText}`);

    // Another owner cannot delete emp's reminder.
    const otherDel = makeMsg(otherEmp, `#hapus ${remOnB!.id}`, DEFAULT_BOT_ID);
    await handleMessage(otherDel.msg);
    assert.equal((await db.listPersonalRemindersByOwner(emp)).length, 3);

    // Owner deletes disabled-bot reminder from chat A.
    const ownerDel = makeMsg(emp, `#hapus ${remOnB!.id}`, DEFAULT_BOT_ID);
    await handleMessage(ownerDel.msg);
    assert.ok(ownerDel.replies[0]?.includes('berhasil dihapus'));
    assert.equal((await db.listPersonalRemindersByOwner(emp)).length, 2);

    // 5. #cuti on A and #aktif on B apply employee-wide across chats!
    configure({ date: '2026-12-28', time: '08:00' });
    const cutiA = makeMsg(emp, '#cuti', DEFAULT_BOT_ID);
    await handleMessage(cutiA.msg);
    assert.equal((await db.getActiveLeaves(emp, '2026-12-28')).length, 1);

    const aktifB = makeMsg(emp, '#aktif', BOT_B_ID);
    await handleMessage(aktifB.msg);
    assert.equal((await db.getActiveLeaves(emp, '2026-12-28')).length, 0);

    // 6. Zero eligible bots: disable default bot temporarily too -> explains activation & saves nothing!
    await prisma.whatsappBot.update({ where: { id: DEFAULT_BOT_ID }, data: { status: 'disabled' } });
    try {
      const zeroAttempt = makeMsg(emp, '#ingatkan 16:00 Tanpa bot aktif', DEFAULT_BOT_ID);
      await handleMessage(zeroAttempt.msg);
      assert.ok(zeroAttempt.replies[0]?.includes('Belum ada bot WhatsApp aktif'));
      assert.equal((await db.listPersonalRemindersByOwner(emp)).length, 2);
    } finally {
      await prisma.whatsappBot.update({ where: { id: DEFAULT_BOT_ID }, data: { status: 'active' } });
    }
  });
});
