import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.MENARA_BASE_URL = 'http://menara-trust.test';
  process.env.MENARA_API_KEY = 'trust-test-key';
  process.env.BOT_PHONE = '628110000999';
});

import type { AnyMessageContent } from '@whiskeysockets/baileys';
import { disconnectPrisma, getPrisma } from '../../src/infra/prisma';
import { closeRedis, getRedisConnection } from '../../src/infra/redis';
import { blockReachOut, isReachOutBlocked } from '../../src/infra/reachout-suppression';
import { unknownSenderCooldownKey } from '../../src/infra/unknown-sender-cooldown';
import { handleMessage } from '../../src/modules/handler';
import { setSendMessageOverride } from '../../src/modules/whatsapp/outbound';
import { waState } from '../../src/modules/whatsapp/state';
import { _test as reminderQueueTest, closeReminderQueue } from '../../src/queues/reminder-queue';
import { closeNotificationQueue } from '../../src/queues/notification-queue';
import { runMenaraSnapshot } from '../../src/services/menara-sync.service';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { selectBlastRecipients } from '../../src/services/blast.service';
import * as db from '../../src/db/database';
import { uniquePhone } from './support/real-deps';

const stamp = String(Date.now()).slice(-7);
const menaraId = (n: number) => `mtrust-${stamp}-${n}`;
const createdPhones: string[] = [];
const createdMenaraIds: string[] = [];
const createdReminderIds: string[] = [];
const sentMessages: Array<{ phone: string; content: string | AnyMessageContent }> = [];

const originalFetch = globalThis.fetch;

function makeMsg(phone: string, body: string) {
  const replies: string[] = [];
  return {
    replies,
    msg: {
      id: `msg-${Date.now()}-${Math.random()}`,
      from: `${phone}@s.whatsapp.net`,
      body,
      type: 'text',
      selectedButtonId: null,
      selectedRowId: null,
      raw: {},
      getContact: async () => ({ number: phone, id: { user: phone } }),
      reply: async (text: string) => {
        replies.push(text);
      },
    },
  };
}

describe('Menara authority & Verified contact trust gate (Seam 2)', () => {
  let previousDefaultBotPhone: string | null = null;

  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.$connect();
    const existingDefault = await prisma.whatsappBot.findUnique({ where: { id: 'bot_default' } });
    if (existingDefault) {
      previousDefaultBotPhone = existingDefault.phone;
      await prisma.whatsappBot.update({
        where: { id: 'bot_default' },
        data: { phone: '628110000999' },
      });
    }
    waState.isReady = true;
    setSendMessageOverride(async (phone, content) => {
      sentMessages.push({ phone, content });
      return { key: { id: `wa-${sentMessages.length}` } };
    });
  });

  afterEach(async () => {
    sentMessages.length = 0;
    globalThis.fetch = originalFetch;
    const prisma = getPrisma();
    const redis = getRedisConnection();
    for (const phone of createdPhones.splice(0)) {
      await redis.del(unknownSenderCooldownKey(phone));
      await prisma.reminderCompletion.deleteMany({ where: { phone } });
      await prisma.attendanceLog.deleteMany({ where: { phone } });
      await prisma.flowState.deleteMany({ where: { phone } });
      await prisma.rateLimit.deleteMany({ where: { phone } });
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    for (const id of createdMenaraIds.splice(0)) {
      await prisma.menaraPegawai.deleteMany({ where: { id } });
    }
    for (const id of createdReminderIds.splice(0)) {
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    await prisma.setting.deleteMany({
      where: { key: { in: ['menara_sync_cursor', 'ops.externalSync.menaraAuthorityEnabled', 'ops.trustGate.vcardDisplayName', 'ops.trustGate.vcardOrg'] } },
    });
    operationalSettings.invalidateLocal();
  });

  afterAll(async () => {
    if (previousDefaultBotPhone !== null) {
      await getPrisma()
        .whatsappBot.update({
          where: { id: 'bot_default' },
          data: { phone: previousDefaultBotPhone },
        })
        .catch(() => {});
    }
    setSendMessageOverride(null);
    waState.isReady = false;
    await closeReminderQueue();
    await closeNotificationQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('migration SQL classifies users with ReminderCompletion or AttendanceLog as verified and others as cold', async () => {
    const prisma = getPrisma();
    const pComp = uniquePhone();
    const pAtt = uniquePhone();
    const pCold = uniquePhone();
    createdPhones.push(pComp, pAtt, pCold);

    const remId = `rem-mig-${stamp}`;
    createdReminderIds.push(remId);
    await prisma.reminderDefinition.create({
      data: { id: remId, title: 'Test', time: '07:25', days: '[1,2,3,4,5]', messageTemplate: 'Hi' },
    });

    await prisma.user.createMany({
      data: [
        { phone: pComp, name: 'With Completion', contactTrust: 'cold' },
        { phone: pAtt, name: 'With Attendance', contactTrust: 'cold' },
        { phone: pCold, name: 'No History', contactTrust: 'cold' },
      ],
    });
    await prisma.reminderCompletion.create({
      data: { phone: pComp, date: '2026-12-19', reminderId: remId, confirmedAt: '07:30', method: 'manual' },
    });
    await prisma.attendanceLog.create({
      data: { phone: pAtt, date: '2026-12-19', type: 'pagi', confirmedAt: '07:31', method: 'manual' },
    });

    // Execute the backfill UPDATE statement from the migration file directly.
    const sql = readFileSync(
      resolve(process.cwd(), 'prisma/migrations/20261220100000_user_contact_trust/migration.sql'),
      'utf8',
    );
    const updateStmt = sql.slice(sql.indexOf('UPDATE "users"'));
    await prisma.$executeRawUnsafe(updateStmt);

    const [uComp, uAtt, uCold] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { phone: pComp } }),
      prisma.user.findUniqueOrThrow({ where: { phone: pAtt } }),
      prisma.user.findUniqueOrThrow({ where: { phone: pCold } }),
    ]);

    assert.equal(uComp.contactTrust, 'verified');
    assert.ok(uComp.verifiedAt instanceof Date);
    assert.equal(uAtt.contactTrust, 'verified');
    assert.ok(uAtt.verifiedAt instanceof Date);
    assert.equal(uCold.contactTrust, 'cold');
    assert.equal(uCold.verifiedAt, null);
  });

  test('newly synced Menara employees start as cold contacts', async () => {
    const prisma = getPrisma();
    const pNew = uniquePhone();
    const mId = menaraId(1);
    createdPhones.push(pNew);
    createdMenaraIds.push(mId);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              id: mId,
              nip: `19900101201503${stamp.slice(-4)}`,
              namaLengkap: 'Pegawai Baru Menara',
              jabatan: 'Statistisi',
              unitKerja: { name: 'BPS Provinsi' },
              nomorHp: `0${pNew.slice(2)}`,
              status: 'AKTIF',
              deleted: false,
              updatedAt: new Date().toISOString(),
            },
          ],
          snapshotCursor: '50',
          nextAfterId: null,
          hasMore: false,
        }),
        { status: 200 },
      )) as typeof fetch;

    const summary = await runMenaraSnapshot({ dryRun: false });
    assert.equal(summary.counts.created, 1);

    const created = await prisma.user.findUniqueOrThrow({ where: { phone: pNew } });
    assert.equal(created.menaraPegawaiId, mId);
    assert.equal(created.contactTrust, 'cold');
    assert.equal(created.verifiedAt, null);
  });

  test('unknown WhatsApp sender under Menara authority creates no user/flow row and receives rate-limited Menara reply', async () => {
    const prisma = getPrisma();
    const unknownPhone = uniquePhone();
    createdPhones.push(unknownPhone);

    const first = makeMsg(unknownPhone, 'Halo bot');
    await handleMessage(first.msg);

    assert.equal(await prisma.user.findUnique({ where: { phone: unknownPhone } }), null);
    assert.equal(await prisma.flowState.findUnique({ where: { phone: unknownPhone } }), null);
    assert.equal(first.replies.length, 1);
    assert.match(first.replies[0]!, /Menara/i);

    // Second message within cooldown window is rate-limited (no reply spam, still no rows).
    const second = makeMsg(unknownPhone, 'Halo lagi');
    await handleMessage(second.msg);

    assert.equal(await prisma.user.findUnique({ where: { phone: unknownPhone } }), null);
    assert.equal(await prisma.flowState.findUnique({ where: { phone: unknownPhone } }), null);
    assert.equal(second.replies.length, 0);
  });

  test('Menara-linked users reject #nama and #removeuser via WhatsApp', async () => {
    const prisma = getPrisma();
    const adminPhone = uniquePhone();
    const empPhone = uniquePhone();
    const mId = menaraId(2);
    createdPhones.push(adminPhone, empPhone);
    createdMenaraIds.push(mId);

    await prisma.menaraPegawai.create({
      data: { id: mId, nip: '199101012015030001', namaLengkap: 'Nama Resmi Menara', status: 'AKTIF', nomorHp: empPhone },
    });
    await prisma.user.createMany({
      data: [
        { phone: adminPhone, name: 'Admin', role: 'admin', contactTrust: 'verified', verifiedAt: new Date() },
        { phone: empPhone, name: 'Nama Resmi Menara', role: 'user', contactTrust: 'verified', verifiedAt: new Date(), menaraPegawaiId: mId },
      ],
    });

    const namaMsg = makeMsg(empPhone, '#nama Nama Palsu');
    await handleMessage(namaMsg.msg);
    assert.match(namaMsg.replies[0] ?? '', /Menara/i);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { phone: empPhone } })).name, 'Nama Resmi Menara');

    const removeMsg = makeMsg(adminPhone, `#removeuser ${empPhone}`);
    await handleMessage(removeMsg.msg);
    assert.match(removeMsg.replies[0] ?? '', /Menara|isActive/i);
    assert.notEqual(await prisma.user.findUnique({ where: { phone: empPhone } }), null);
  });

  test('inbound message from registered Cold contact atomically promotes to Verified, clears 463 block, and sends activation confirmation + vCard', async () => {
    const prisma = getPrisma();
    const coldPhone = uniquePhone();
    createdPhones.push(coldPhone);

    await operationalSettings.update({
      'trustGate.vcardDisplayName': 'BPS Resmi Bot',
      'trustGate.vcardOrg': 'BPS Kaltara',
    });

    await prisma.user.create({
      data: { phone: coldPhone, name: 'Siti Pegawai', role: 'user', isActive: true, contactTrust: 'cold' },
    });
    await blockReachOut(coldPhone, 60_000);
    assert.equal(await isReachOutBlocked(coldPhone), true);

    const inbound = makeMsg(coldPhone, 'Aktifkan');
    await handleMessage(inbound.msg);

    const updated = await prisma.user.findUniqueOrThrow({ where: { phone: coldPhone } });
    assert.equal(updated.contactTrust, 'verified');
    assert.ok(updated.verifiedAt instanceof Date);
    assert.equal(await isReachOutBlocked(coldPhone), false);

    assert.equal(inbound.replies.length, 1);
    assert.match(inbound.replies[0]!, /terverifikasi/i);

    const vcardSend = sentMessages.find((m) => m.phone === coldPhone && typeof m.content === 'object');
    assert.ok(vcardSend, 'expected official vCard message to be sent');
    const contactsPayload = (vcardSend.content as { contacts: { displayName: string; contacts: Array<{ vcard: string }> } }).contacts;
    assert.equal(contactsPayload.displayName, 'BPS Resmi Bot');
    assert.match(contactsPayload.contacts[0]!.vcard, /FN:BPS Resmi Bot/);
    assert.match(contactsPayload.contacts[0]!.vcard, /ORG:BPS Kaltara/);
    assert.match(contactsPayload.contacts[0]!.vcard, /waid=628110000999/);
  });

  test('#broadcast blast recipient selection skips Cold contacts and includes Verified contacts', async () => {
    const prisma = getPrisma();
    const senderPhone = uniquePhone();
    const verifiedPhone = uniquePhone();
    const coldPhone = uniquePhone();
    createdPhones.push(senderPhone, verifiedPhone, coldPhone);

    await prisma.user.createMany({
      data: [
        { phone: senderPhone, name: 'Admin', role: 'admin', contactTrust: 'verified', verifiedAt: new Date() },
        { phone: verifiedPhone, name: 'Verified User', role: 'user', contactTrust: 'verified', verifiedAt: new Date() },
        { phone: coldPhone, name: 'Cold User', role: 'user', contactTrust: 'cold' },
      ],
    });

    const selection = await selectBlastRecipients({
      allPhones: [senderPhone, verifiedPhone, coldPhone],
      senderPhone,
      botPhone: '628110000999',
      maxRecipients: 100,
      skipColdContacts: true,
      getPhonesWithInteraction: (phones) => db.getPhonesWithInteraction(phones),
    });

    assert.deepEqual(selection.validPhones, [verifiedPhone]);
    assert.equal(selection.skippedCold, 1);
  });

  test('activation_invite worker job sends greeting and official vCard to a Cold contact', async () => {
    const prisma = getPrisma();
    const coldPhone = uniquePhone();
    createdPhones.push(coldPhone);

    await operationalSettings.update({
      'trustGate.vcardDisplayName': 'BPS Invite Bot',
      'trustGate.vcardOrg': 'BPS Pusat',
    });

    await prisma.user.create({
      data: { phone: coldPhone, name: 'Andi Cold', role: 'user', isActive: true, contactTrust: 'cold' },
    });

    await reminderQueueTest.processReminderJob({
      id: 'invite-job-1',
      data: {
        kind: 'activation_invite',
        phone: coldPhone,
        name: 'Andi Cold',
        expiresAtMs: Date.now() + 60_000,
      },
    } as never);

    assert.equal(sentMessages.length, 2);
    assert.equal(typeof sentMessages[0]!.content, 'string');
    assert.match(sentMessages[0]!.content as string, /Andi Cold/);
    assert.equal(typeof sentMessages[1]!.content, 'object');
    const contactsPayload = (sentMessages[1]!.content as { contacts: { displayName: string; contacts: Array<{ vcard: string }> } }).contacts;
    assert.equal(contactsPayload.displayName, 'BPS Invite Bot');
    assert.match(contactsPayload.contacts[0]!.vcard, /BEGIN:VCARD/);
  });
});
