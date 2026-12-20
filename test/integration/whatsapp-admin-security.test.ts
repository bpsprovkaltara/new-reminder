import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import { _test as waTest } from '../../src/modules/whatsapp';
import { handleMessage } from '../../src/interfaces/whatsapp/message.controller';
import type { IncomingMessage } from '../../src/interfaces/whatsapp/incoming-message';

const phones: string[] = [];
let seq = 0;

/** uniquePhone() is too long for isLikelyPhone/#adduser; keep 62 + 11 digits. */
function waPhone(): string {
  seq += 1;
  return `62899${String(Date.now()).slice(-5)}${String(seq).padStart(3, '0')}`;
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

async function seedUser(role: 'admin' | 'user', name = 'Security Test'): Promise<string> {
  const phone = waPhone();
  phones.push(phone);
  await userRepo.upsertUserRow(getPrisma(), phone, name, role);
  await userRepo.promoteUserToVerified(getPrisma(), phone);
  return phone;
}

describe('WhatsApp admin: keamanan dan audit', () => {
  beforeAll(async () => {
    await getPrisma().$connect();
    waTest.setIsReady(true);
    waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-test' } }));
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.leaveRequest.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
  });

  afterAll(async () => {
    waTest.setSendMessageOverride(null);
    await closeRedis();
    await disconnectPrisma();
  });

  test('pesan dari LID yang belum ter-resolve diabaikan, tidak ada broadcast', async () => {
    const startedAt = new Date();
    const replies: string[] = [];
    await handleMessage(fakeMsg(`lid${Date.now()}@lid`, '#broadcast halo', replies));
    assert.deepEqual(replies, []);
    const audits = await getPrisma().adminAuditLog.count({
      where: { action: 'wa_broadcast', createdAt: { gte: startedAt } },
    });
    assert.equal(audits, 0);
  });

  test('#adduser pada admin lain mempertahankan role admin dan dicatat audit', async () => {
    const sender = await seedUser('admin');
    const target = await seedUser('admin', 'Nama Lama');
    const replies: string[] = [];
    await handleMessage(fakeMsg(`${sender}@s.whatsapp.net`, `#adduser ${target} Nama Baru`, replies));

    const user = await getPrisma().user.findUnique({ where: { phone: target } });
    assert.equal(user?.role, 'admin');
    assert.equal(user?.name, 'Nama Baru');
    const audits = await getPrisma().adminAuditLog.findMany({
      where: { action: 'wa_user_upsert', targetId: target },
    });
    assert.equal(audits.length, 1);
    assert.equal((audits[0]!.metadata as { actorPhone?: string }).actorPhone, sender);
  });

  test('persetujuan izin bersamaan oleh dua admin hanya diproses sekali', async () => {
    const adminA = await seedUser('admin');
    const adminB = await seedUser('admin');
    const requester = await seedUser('user');
    const leave = await getPrisma().leaveRequest.create({
      data: { phone: requester, startDate: '2026-10-26', endDate: '2026-10-27', reason: 'test', status: 'pending' },
    });
    const replies: string[] = [];
    await Promise.all([
      handleMessage(fakeMsg(`${adminA}@s.whatsapp.net`, `leave_ok_${leave.id}`, replies)),
      handleMessage(fakeMsg(`${adminB}@s.whatsapp.net`, `leave_ok_${leave.id}`, replies)),
    ]);

    assert.equal(replies.filter((r) => r.includes('berhasil *disetujui*')).length, 1, replies.join(' | '));
    const row = await getPrisma().leaveRequest.findUnique({ where: { id: leave.id } });
    assert.equal(row?.status, 'approved');
    await getPrisma().adminAuditLog.deleteMany({ where: { targetId: String(leave.id) } });
  });
});
