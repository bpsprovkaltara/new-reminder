import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

vi.hoisted(() => {
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
  process.env.OUTBOUND_JITTER_MS = '0';
});

import { uniquePhone } from './support/real-deps';
import { getPrisma } from '../../src/infra/prisma';
import * as db from '../../src/db/database';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';
import { operationalSettings } from '../../src/services/operational-settings.service';
import {
  closeNotificationQueue,
  getNotificationQueue,
  _test as notifQueueTest,
  type NotificationJobPayload,
} from '../../src/queues/notification-queue';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import { DEFAULT_BOT_ID } from '../../src/services/whatsapp-bot.service';
import { _test as waTest } from '../../src/modules/whatsapp';

const RUN = Date.now();
const BOT_B_ID = `bot_blast_b_${RUN}`;
const BOT_B_PHONE = `62891${String(RUN).slice(-8)}`;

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

describe('#128 blast preview and confirmation from a selected bot (integration)', () => {
  const createdPhones: string[] = [];
  const queuedJobIds: string[] = [];

  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.whatsappBot.upsert({
      where: { id: BOT_B_ID },
      create: {
        id: BOT_B_ID,
        name: 'Bot Blast B',
        sessionId: `session_blast_b_${RUN}`,
        phone: BOT_B_PHONE,
        status: 'active',
        pairedAt: new Date(),
      },
      update: { status: 'active', phone: BOT_B_PHONE },
    });
  });

  afterEach(async () => {
    waTest.multiBot.disable();
    const prisma = getPrisma();
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'active' } }).catch(() => {});
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.antiBan.' } } });
    operationalSettings.invalidateLocal();
    for (const id of queuedJobIds.splice(0)) {
      const job = await getNotificationQueue().getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    await closeNotificationQueue();
  });

  afterAll(async () => {
    const prisma = getPrisma();
    for (const phone of createdPhones) {
      await clearReachOut(phone, DEFAULT_BOT_ID);
      await clearReachOut(phone, BOT_B_ID);
      await prisma.rateLimit.deleteMany({ where: { phone } });
      await prisma.flowState.deleteMany({ where: { phone } });
      await prisma.notification.deleteMany({ where: { phone } });
      await prisma.userBotTrust.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.whatsappBot.deleteMany({ where: { id: BOT_B_ID } });
  });

  test('composes on A for B with accurate eligibility counts, blocks wrong-chat/changed-audience/disabled-bot/repeat confirmation, sends only via B, and audits without message text', async () => {
    const prisma = getPrisma();
    const admin = uniquePhone();
    const eligB = uniquePhone();
    const coldOnB = uniquePhone();
    const blockedOnB = uniquePhone();
    const lateVerifiedB = uniquePhone();
    createdPhones.push(admin, eligB, coldOnB, blockedOnB, lateVerifiedB);

    // Explicitly turn OFF legacy blastSkipColdContacts to prove per-bot verification is still strictly enforced!
    await operationalSettings.update({ 'antiBan.blastSkipColdContacts': false });

    await prisma.user.createMany({
      data: [
        { phone: admin, name: 'Admin Blast', role: 'admin', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: eligB, name: 'Pegawai Verified B', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: coldOnB, name: 'Pegawai A Only', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: blockedOnB, name: 'Pegawai Blocked B', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
        { phone: lateVerifiedB, name: 'Pegawai Late B', role: 'user', isActive: true, contactTrust: 'cold' },
      ],
    });
    await db.promoteUserToVerified(admin, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(admin, BOT_B_ID);
    await db.promoteUserToVerified(eligB, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(eligB, BOT_B_ID);
    await db.promoteUserToVerified(coldOnB, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(blockedOnB, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(blockedOnB, BOT_B_ID);
    await blockReachOut(blockedOnB, 60_000, BOT_B_ID);

    const secretAnnouncement = `Pengumuman Rahasia ${RUN}`;

    // 1. Admin composes #broadcast on Bot A -> prompted to choose between active bots (A and B).
    const compose = makeMsg(admin, `#broadcast ${secretAnnouncement}`, DEFAULT_BOT_ID);
    await handleMessage(compose.msg);
    assert.ok(compose.replies[0]?.includes('Pilih Akun Pengirim Broadcast'));
    assert.ok(compose.replies[0]?.includes('Bot Blast B'));

    // Choose Bot B (option 2) in chat A -> preview shown, ZERO notifications persisted/enqueued yet!
    const pickB = makeMsg(admin, '2', DEFAULT_BOT_ID);
    await handleMessage(pickB.msg);
    const previewText = pickB.replies[0] ?? '';
    assert.ok(previewText.includes('Pratinjau Broadcast'), previewText);
    assert.ok(previewText.includes('Bot Blast B') && previewText.includes(BOT_B_PHONE));
    assert.ok(previewText.includes('Penerima memenuhi syarat: *1*'), `expected exactly 1 eligible (eligB), got: ${previewText}`);
    assert.ok(previewText.includes('dibatasi WhatsApp 463): *1*'), previewText);
    assert.equal(await prisma.notification.count({ where: { phone: { in: createdPhones } } }), 0, 'zero sends before approval');

    // 2. Wrong-chat reply (admin says KIRIM in Bot B instead of originating chat A) -> must NOT enqueue!
    const wrongChat = makeMsg(admin, 'KIRIM', BOT_B_ID);
    await handleMessage(wrongChat.msg);
    assert.equal(await prisma.notification.count({ where: { phone: { in: createdPhones } } }), 0, 'wrong-chat reply must not approve');

    // 3. Audience changes before confirmation (lateVerifiedB verifies on B) -> confirmation refreshes preview & enqueues NOTHING!
    await db.promoteUserToVerified(lateVerifiedB, BOT_B_ID);
    const staleConfirm = makeMsg(admin, 'KIRIM', DEFAULT_BOT_ID);
    await handleMessage(staleConfirm.msg);
    assert.ok(staleConfirm.replies[0]?.includes('Pratinjau Blast Diperbarui'), staleConfirm.replies.join(' | '));
    assert.ok(staleConfirm.replies[0]?.includes('Penerima memenuhi syarat: *2*'));
    assert.equal(await prisma.notification.count({ where: { phone: { in: createdPhones } } }), 0, 'changed audience must require fresh confirmation');

    // 4. Disable Bot B before confirming -> cancels cleanly with zero enqueues!
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'disabled' } });
    const confirmWhileDisabled = makeMsg(admin, 'KIRIM', DEFAULT_BOT_ID);
    await handleMessage(confirmWhileDisabled.msg);
    assert.ok(confirmWhileDisabled.replies[0]?.includes('dinonaktifkan'));
    assert.equal(await prisma.notification.count({ where: { phone: { in: createdPhones } } }), 0);

    // 5. Re-enable Bot B, compose fresh preview on A for B, and fire TWO concurrent confirmations -> enqueued AT MOST ONCE!
    await prisma.whatsappBot.update({ where: { id: BOT_B_ID }, data: { status: 'active' } });
    await prisma.rateLimit.deleteMany({ where: { phone: admin } });
    await handleMessage(makeMsg(admin, `#broadcast ${secretAnnouncement}`, DEFAULT_BOT_ID).msg);
    await handleMessage(makeMsg(admin, '2', DEFAULT_BOT_ID).msg);

    const confirm1 = makeMsg(admin, 'KIRIM', DEFAULT_BOT_ID);
    const confirm2 = makeMsg(admin, 'KIRIM', DEFAULT_BOT_ID);
    await Promise.all([handleMessage(confirm1.msg), handleMessage(confirm2.msg)]);

    const confirmedNotifications = await prisma.notification.findMany({
      where: { phone: { in: createdPhones } },
    });
    assert.equal(confirmedNotifications.length, 2, 'must enqueue exactly 2 notifications once (eligB + lateVerifiedB)');
    assert.deepEqual(
      confirmedNotifications.map((n) => n.phone).sort(),
      [eligB, lateVerifiedB].sort(),
    );
    for (const n of confirmedNotifications) {
      assert.equal(n.botId, BOT_B_ID, 'every blast notification must bind to Bot B');
    }

    // 6. Process queued jobs -> ONLY Bot B sends to the confirmed eligible audience!
    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_blast_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    const notifIds = new Set(confirmedNotifications.map((n) => n.id));
    const jobs = (await getNotificationQueue().getJobs(['waiting', 'delayed', 'prioritized'])).filter((j) =>
      notifIds.has(j.data.notificationId),
    );
    assert.equal(jobs.length, 2);
    for (const job of jobs) {
      if (job.id) queuedJobIds.push(job.id);
      await notifQueueTest.processNotificationJob(job as unknown as Job<NotificationJobPayload>);
      await job.remove();
    }
    assert.equal(waTest.multiBot.getSent(BOT_B_ID).length, 2);
    assert.equal(waTest.multiBot.getSent(DEFAULT_BOT_ID).length, 0);

    // 7. Audit records actor, sender, outcome, and NEVER contains message text!
    const audits = await prisma.adminAuditLog.findMany({
      where: { action: 'wa_broadcast' },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    const enqueuedAudit = audits.find(
      (a) =>
        (a.metadata as Record<string, unknown>).actorPhone === admin &&
        (a.metadata as Record<string, unknown>).outcome === 'enqueued',
    );
    assert.ok(enqueuedAudit, 'expected enqueued wa_broadcast audit entry');
    assert.equal((enqueuedAudit.metadata as Record<string, unknown>).botId, BOT_B_ID);
    assert.equal((enqueuedAudit.metadata as Record<string, unknown>).enqueued, 2);
    assert.ok(
      !JSON.stringify(enqueuedAudit.metadata).includes(secretAnnouncement),
      'audit metadata must never include blast message text',
    );
  });

  test('starting #broadcast on Bot B does not clobber an active #ingatkan draft on Bot A', async () => {
    const admin = uniquePhone();
    const verifiedB = uniquePhone();
    createdPhones.push(admin, verifiedB);

    await db.upsertUser(admin, 'Admin CrossFlow', 'admin');
    await db.promoteUserToVerified(admin, DEFAULT_BOT_ID);
    await db.promoteUserToVerified(admin, BOT_B_ID);
    await db.upsertUser(verifiedB, 'Pegawai CrossFlow B', 'user');
    await db.promoteUserToVerified(verifiedB, BOT_B_ID);

    waTest.multiBot.enable();
    waTest.multiBot.registerBot({ botId: DEFAULT_BOT_ID, sessionId: 'default', phone: '6280000000001', isReady: true });
    waTest.multiBot.registerBot({ botId: BOT_B_ID, sessionId: `session_blast_b_${RUN}`, phone: BOT_B_PHONE, isReady: true });

    const sendInbound = async (botId: string, phone: string, body: string): Promise<string[]> => {
      const m = makeMsg(phone, body, botId);
      await handleMessage(m.msg as never);
      return m.replies;
    };

    // 1. Admin starts #ingatkan on Bot A (waiting for schedule/bot confirmation).
    const rPersonal = await sendInbound(DEFAULT_BOT_ID, admin, '#ingatkan');
    assert.match(rPersonal[0] ?? '', /Pengingat Pribadi|Apa isi pengingat/i);

    // 2. Same admin starts #broadcast on Bot B in parallel.
    const rBlast = await sendInbound(BOT_B_ID, admin, '#broadcast Pengumuman paralel aman');
    assert.match(rBlast[0] ?? '', /Pilih Akun Pengirim Broadcast/i);

    // 3. Continuing #ingatkan on Bot A still advances the personal draft (not clobbered by #broadcast!).
    const rPersonalNext = await sendInbound(DEFAULT_BOT_ID, admin, 'Cek berkas sore');
    assert.match(rPersonalNext[0] ?? '', /Kapan pengingat|jadwal|jam/i);

    // 4. Continuing #broadcast on Bot B still accepts the bot choice (not clobbered by #ingatkan!).
    const rBlastNext = await sendInbound(BOT_B_ID, admin, '2');
    assert.match(rBlastNext[0] ?? '', /Pratinjau Broadcast/i);

    // Clean up both drafts.
    await sendInbound(DEFAULT_BOT_ID, admin, 'batal');
    await sendInbound(BOT_B_ID, admin, 'BATAL');
  });
});
