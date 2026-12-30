import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const REMINDER_ID = `atomic_${Date.now()}`;
const CSRF = 'csrf-participants-atomic';
const phones: string[] = [];

describe('POST /reminders/:id/participants: semua atau tidak sama sekali', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: 'participants-admin', email: 'admin@example.test' } });
    app = await buildWebApp();
    await getPrisma().reminderDefinition.create({
      data: { id: REMINDER_ID, title: 'Atomic', time: '08:00', days: [1], messageTemplate: 'hi', target: 'custom' },
    });
  });

  afterEach(async () => {
    const prisma = getPrisma();
    await prisma.adminAuditLog.deleteMany({ where: { targetId: REMINDER_ID } });
    for (const phone of phones.splice(0)) await prisma.user.deleteMany({ where: { phone } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: 'participants-admin' } });
    await getPrisma().reminderDefinition.deleteMany({ where: { id: REMINDER_ID } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function seedUser(): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Participant', 'user');
    return phone;
  }

  function addParticipants(list: string[]) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/reminders/${REMINDER_ID}/participants`,
      cookies: { [COOKIE_ACCESS]: signAccess('participants-admin', 'admin@example.test'), [COOKIE_CSRF]: CSRF },
      headers: { 'x-csrf-token': CSRF },
      payload: { phones: list },
    });
  }

  const count = () => getPrisma().reminderParticipant.count({ where: { reminderId: REMINDER_ID } });

  test('nomor tak dikenal di tengah daftar tidak menyisakan participant sebagian', async () => {
    const known = await seedUser();
    const known2 = await seedUser();
    const res = await addParticipants([known, '62899000000000', known2]);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
    assert.equal(await count(), 0);

    const ok = await addParticipants([known, known2]);
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(await count(), 2);
  });
});
