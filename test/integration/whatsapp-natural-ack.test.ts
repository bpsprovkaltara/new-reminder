import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import * as db from '../../src/db/database';
import { getCurrentDate } from '../../src/config/time';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { handleMessage, type IncomingMessage } from '../../src/interfaces/whatsapp/message.controller';
import { uniquePhone } from './support/real-deps';

const RUN = Date.now();
const reminderIds: string[] = [];
const phones: string[] = [];

function remId(suffix: string): string {
  const id = `wnack_${RUN}_${suffix}`;
  reminderIds.push(id);
  return id;
}

function fakeIncoming(
  phone: string,
  body: string,
  quotedMessageId: string | null = null,
): { msg: IncomingMessage; replies: string[] } {
  const replies: string[] = [];
  const msg: IncomingMessage = {
    id: `in-${RUN}-${Math.random().toString(36).slice(2, 8)}`,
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

async function seedVerifiedUser(name: string): Promise<string> {
  const phone = uniquePhone();
  phones.push(phone);
  await db.upsertUser(phone, name, 'user');
  await db.promoteUserToVerified(phone);
  return phone;
}

describe('WhatsApp natural acknowledgement, quote-reply, LIFO & #setwaktu removal (integration)', () => {
  beforeAll(async () => {
    await db.connect();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of reminderIds.splice(0)) {
      await prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } });
      await prisma.autoResendState.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.reminderCompletion.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.rateLimit.deleteMany({ where: { phone } });
      await prisma.pendingReminderContext.deleteMany({ where: { phone } });
      await prisma.autoResendState.deleteMany({ where: { phone } });
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
  });

  afterAll(async () => {
    await closeRedis();
    await disconnectPrisma();
  });

  test('unquoted natural reply confirms the most recently sent pending reminder (LIFO), stops follow-ups, and informs about remaining pending', async () => {
    const phone = await seedVerifiedUser('LIFO User');
    const today = getCurrentDate();
    const idA = remId('lifo_a');
    const idB = remId('lifo_b');

    await db.upsertReminderDefinition({
      id: idA,
      title: 'Laporan Mingguan',
      time: '08:00',
      days: '[1,2,3,4,5]',
      messageTemplate: 'Halo {name}',
      ackMode: 'any_reply',
      target: 'all_active',
      maxFollowups: 2,
      isActive: true,
    });
    await db.upsertReminderDefinition({
      id: idB,
      title: 'Cek Inventaris',
      time: '09:00',
      days: '[1,2,3,4,5]',
      messageTemplate: 'Halo {name}',
      confirmedTemplate: 'Mantap *{name}*, *{title}* beres!',
      ackMode: 'any_reply',
      target: 'all_active',
      maxFollowups: 2,
      isActive: true,
    });

    await db.setPendingReminderContext(phone, idA, today, 'wa-lifo-a');
    await new Promise((r) => setTimeout(r, 25));
    await db.setPendingReminderContext(phone, idB, today, 'wa-lifo-b');

    await getPrisma().autoResendState.create({
      data: {
        phone,
        date: today,
        reminderId: idB,
        followupCount: 0,
        maxFollowups: 2,
        nextRunAt: new Date(Date.now() + 300_000).toISOString(),
        name: 'LIFO User',
        reminderTitle: 'Cek Inventaris',
      },
    });

    const { msg, replies } = fakeIncoming(phone, 'siap 👍');
    await handleMessage(msg);

    const compB = await db.getReminderCompletion(phone, idB, today);
    const compA = await db.getReminderCompletion(phone, idA, today);
    assert.ok(compB, 'most recent pending reminder (B) must be confirmed first (LIFO)');
    assert.equal(compA, null, 'older pending reminder (A) must remain unconfirmed');

    const arB = await getPrisma().autoResendState.findUnique({
      where: { phone_date_reminderId: { phone, date: today, reminderId: idB } },
    });
    assert.equal(arB, null, 'follow-ups for confirmed reminder must be stopped');

    const joined = replies.join('\n');
    assert.ok(joined.includes('Mantap *LIFO User*, *Cek Inventaris* beres!'), `unexpected reply: ${joined}`);
    assert.ok(joined.includes('Laporan Mingguan'), 'must inform employee about remaining pending reminder');
    assert.ok(!joined.includes('Balas *1*'), 'must not contain legacy Balas *1* wording');
  });

  test('quote-replying to an earlier reminder bubble confirms that exact reminder instead of the newest pending', async () => {
    const phone = await seedVerifiedUser('Quote User');
    const today = getCurrentDate();
    const idA = remId('quote_a');
    const idB = remId('quote_b');

    await db.upsertReminderDefinition({
      id: idA,
      title: 'Agenda Pertama',
      time: '08:00',
      days: '[1,2,3,4,5]',
      messageTemplate: 'Halo {name}',
      ackMode: 'any_reply',
      target: 'all_active',
      maxFollowups: 1,
      isActive: true,
    });
    await db.upsertReminderDefinition({
      id: idB,
      title: 'Agenda Kedua',
      time: '09:00',
      days: '[1,2,3,4,5]',
      messageTemplate: 'Halo {name}',
      ackMode: 'any_reply',
      target: 'all_active',
      maxFollowups: 1,
      isActive: true,
    });

    await db.setPendingReminderContext(phone, idA, today, 'wa-quote-a');
    await new Promise((r) => setTimeout(r, 25));
    await db.setPendingReminderContext(phone, idB, today, 'wa-quote-b');

    const { msg, replies } = fakeIncoming(phone, 'sudah', 'wa-quote-a');
    await handleMessage(msg);

    const compA = await db.getReminderCompletion(phone, idA, today);
    const compB = await db.getReminderCompletion(phone, idB, today);
    assert.ok(compA, 'quoted reminder A must be confirmed');
    assert.equal(compB, null, 'unquoted newer reminder B must remain pending');
    assert.ok(replies.join('\n').includes('Agenda Pertama'));
    assert.ok(replies.join('\n').includes('Agenda Kedua'));
  });

  test('keyword ackMode requires case-insensitive configured keyword match', async () => {
    const phone = await seedVerifiedUser('Keyword User');
    const today = getCurrentDate();
    const idKw = remId('kw');

    await db.upsertReminderDefinition({
      id: idKw,
      title: 'Verifikasi Data',
      time: '10:00',
      days: '[1,2,3,4,5]',
      messageTemplate: 'Halo {name}',
      ackMode: 'keyword',
      ackKeywords: ['selesai', 'done'],
      target: 'all_active',
      maxFollowups: 1,
      isActive: true,
    });
    await db.setPendingReminderContext(phone, idKw, today, 'wa-kw-1');

    const miss = fakeIncoming(phone, 'halo');
    await handleMessage(miss.msg);
    assert.equal(await db.getReminderCompletion(phone, idKw, today), null);

    const hit = fakeIncoming(phone, 'DONE');
    await handleMessage(hit.msg);
    assert.ok(await db.getReminderCompletion(phone, idKw, today), 'case-insensitive keyword must confirm');
    assert.ok(!hit.replies.join('\n').toLowerCase().includes('absen'));
  });

  test('retires legacy numeric quick-reply codes 2, 3, 4 and removes #setwaktu from regular employee commands', async () => {
    const phone = await seedVerifiedUser('Legacy Guard User');

    for (const code of ['2', '3', '4']) {
      const { msg, replies } = fakeIncoming(phone, code);
      await handleMessage(msg);
      const out = replies.join('\n');
      assert.ok(!out.includes('diingatkan kembali'), `code ${code} must not trigger legacy snooze`);
      assert.ok(!out.includes('Cuti dicatat'), `code ${code} must not trigger legacy cuti`);
      assert.ok(!out.includes('Perjadin dicatat'), `code ${code} must not trigger legacy perjadin`);
    }

    // Ensure #setwaktu cannot mutate global reminder schedule for regular employees
    const before = await db.getReminderDefinitionById('absen_pagi');
    const originalTime = before?.time;

    const setWaktu = fakeIncoming(phone, '#setwaktu pagi 05:11');
    await handleMessage(setWaktu.msg);

    const after = await db.getReminderDefinitionById('absen_pagi');
    assert.equal(after?.time, originalTime, '#setwaktu must not mutate global schedule');
    assert.ok(!setWaktu.replies.join('\n').includes('diatur ke 05:11'));
  });
});
