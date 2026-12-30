import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { buildWebApp, type WebApp } from './support/web-app';
import * as db from '../../src/db/database';
import { getCurrentDate } from '../../src/config/time';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import {
  PERSONAL_REMINDER_MASKED_BODY,
  PERSONAL_REMINDER_MASKED_TITLE,
} from '../../src/web/mappers';
import { uniquePhone } from './support/real-deps';

const RUN = Date.now();
const ADMIN_ID = 'web-personal-privacy-admin';
const CSRF = 'csrf-personal-privacy';
const phones: string[] = [];
const reminderIds: string[] = [];

describe('Personal Reminders privacy masking & Settings HTTP API (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'privacy@test' } });
    app = await buildWebApp();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of reminderIds.splice(0)) {
      await prisma.reminderDelivery.deleteMany({ where: { reminderId: id } });
      await prisma.reminderCompletion.deleteMany({ where: { reminderId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.reminderDefinition.deleteMany({ where: { ownerPhone: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.personalReminders.' } } });
    operationalSettings.invalidateLocal();
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminReq(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: { [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'privacy@test'), [COOKIE_CSRF]: CSRF },
      headers: method === 'GET' ? {} : { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('masks personal reminder title and templates across all Web Admin REST endpoints while exposing owner, schedule, status, and aggregate health', async () => {
    const phone = uniquePhone();
    phones.push(phone);
    await db.upsertUser(phone, 'Siti Rahasia', 'user');
    await db.promoteUserToVerified(phone);

    const personalId = `personal_${RUN}_secret`;
    reminderIds.push(personalId);
    const secretTitle = 'Catatan Medis Pribadi Sangat Rahasia';
    const secretBody = 'Jangan lupa jadwal konsultasi dokter pukul 15:00';
    const pausedAt = new Date('2026-12-20T05:00:00.000Z');

    await db.upsertReminderDefinition({
      id: personalId,
      scope: 'personal',
      ownerPhone: phone,
      title: secretTitle,
      time: '15:00',
      scheduleType: 'weekly',
      days: '[1,3]',
      messageTemplate: secretBody,
      followupTemplate: 'Followup rahasia pribadi',
      confirmedTemplate: 'Konfirmasi rahasia pribadi',
      ackMode: 'any_reply',
      target: 'custom',
      maxFollowups: 2,
      respectHolidays: false,
      respectWorkingDays: false,
      respectMute: true,
      unansweredStreak: 3,
      autoPausedAt: pausedAt,
      isActive: true,
    });

    const today = getCurrentDate();
    const prisma = getPrisma();
    await prisma.reminderDelivery.create({
      data: {
        phone,
        date: today,
        reminderId: personalId,
        kind: 'INITIAL',
        slotTime: '15:00',
        status: 'SENT',
        sentAt: new Date(),
      },
    });
    await db.confirmReminderCompletion(phone, personalId, 'manual', today, '15:02');

    // 1. GET /api/v1/reminders
    const listRes = await adminReq('GET', '/api/v1/reminders');
    assert.equal(listRes.statusCode, 200);
    assert.ok(!listRes.body.includes(secretTitle), 'Secret title must never appear in /reminders');
    assert.ok(!listRes.body.includes(secretBody), 'Secret body must never appear in /reminders');
    const item = listRes.json().reminders.find((r: { id: string }) => r.id === personalId);
    assert.ok(item);
    assert.equal(item.scope, 'personal');
    assert.equal(item.ownerPhone, phone);
    assert.equal(item.ownerName, 'Siti Rahasia');
    assert.equal(item.title, PERSONAL_REMINDER_MASKED_TITLE);
    assert.equal(item.messageTemplate, PERSONAL_REMINDER_MASKED_BODY);
    assert.equal(item.followupTemplate, null);
    assert.equal(item.confirmedTemplate, null);
    assert.equal(item.scheduleType, 'weekly');
    assert.equal(item.unansweredStreak, 3);
    assert.equal(item.autoPausedAt, pausedAt.toISOString());
    assert.deepEqual(item.deliverySummary, {
      sent: 1,
      failed: 0,
      skipped: 0,
      expired: 0,
      completed: 1,
    });

    // 2. GET /api/v1/reminders/:id
    const detailRes = await adminReq('GET', `/api/v1/reminders/${personalId}`);
    assert.equal(detailRes.statusCode, 200);
    assert.ok(!detailRes.body.includes(secretTitle));
    assert.ok(!detailRes.body.includes(secretBody));
    assert.equal(detailRes.json().reminder.title, PERSONAL_REMINDER_MASKED_TITLE);
    assert.equal(detailRes.json().reminder.ownerName, 'Siti Rahasia');
    assert.equal(detailRes.json().reminder.deliverySummary.sent, 1);

    // 3. GET /api/v1/overview, /api/v1/schedule/today, /api/v1/analytics/completions
    for (const url of ['/api/v1/overview', '/api/v1/schedule/today', '/api/v1/analytics/completions']) {
      const res = await adminReq('GET', url);
      assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
      assert.ok(!res.body.includes(secretTitle), `Secret title leaked in ${url}`);
      assert.ok(!res.body.includes(secretBody), `Secret body leaked in ${url}`);
    }

    // 4. All mutation & test endpoints are blocked for personal reminders
    const patchRes = await adminReq('PATCH', `/api/v1/reminders/${personalId}`, { title: 'Hacked' });
    assert.equal(patchRes.statusCode, 403);
    assert.equal(patchRes.json().error, 'personal_reminder_readonly');

    const postOverwriteRes = await adminReq('POST', '/api/v1/reminders', {
      id: personalId,
      title: 'Overwritten Org',
      time: '09:00',
      days: [1, 2, 3, 4, 5],
      messageTemplate: 'Hijacked body',
    });
    assert.equal(postOverwriteRes.statusCode, 403);
    assert.equal(postOverwriteRes.json().error, 'personal_reminder_readonly');
    const stillPersonal = await db.getReminderDefinitionById(personalId);
    assert.equal(stillPersonal?.scope, 'personal');
    assert.equal(stillPersonal?.title, secretTitle);

    const activeRes = await adminReq('PATCH', `/api/v1/reminders/${personalId}/active`, {
      isActive: false,
    });
    assert.equal(activeRes.statusCode, 403);
    assert.equal(activeRes.json().error, 'personal_reminder_readonly');

    const addPartRes = await adminReq('POST', `/api/v1/reminders/${personalId}/participants`, {
      phones: [phone],
    });
    assert.equal(addPartRes.statusCode, 403);
    assert.equal(addPartRes.json().error, 'personal_reminder_readonly');

    const delPartRes = await adminReq(
      'DELETE',
      `/api/v1/reminders/${personalId}/participants/${encodeURIComponent(phone)}`,
    );
    assert.equal(delPartRes.statusCode, 403);
    assert.equal(delPartRes.json().error, 'personal_reminder_readonly');

    const testRes = await adminReq('POST', `/api/v1/reminders/${personalId}/test`, { phone });
    assert.equal(testRes.statusCode, 403);
    assert.equal(testRes.json().error, 'personal_reminder_readonly');
  });

  test('reads and updates Personal Reminders & Trust Gate operational settings', async () => {
    const getRes = await adminReq('GET', '/api/v1/settings');
    assert.equal(getRes.statusCode, 200);
    const s = getRes.json().settings;
    assert.equal(s['personalReminders.enabled'], true);
    assert.equal(s['personalReminders.maxActivePerUser'], 5);
    assert.equal(s['personalReminders.maxFollowups'], 2);
    assert.equal(s['personalReminders.unansweredAutoPauseThreshold'], 3);

    const patchRes = await adminReq('PATCH', '/api/v1/settings', {
      settings: {
        'personalReminders.enabled': false,
        'personalReminders.maxActivePerUser': 8,
        'personalReminders.maxFollowups': 1,
        'personalReminders.unansweredAutoPauseThreshold': 4,
      },
    });
    assert.equal(patchRes.statusCode, 200, patchRes.body);
    const updated = patchRes.json().settings;
    assert.equal(updated['personalReminders.enabled'], false);
    assert.equal(updated['personalReminders.maxActivePerUser'], 8);
    assert.equal(updated['personalReminders.maxFollowups'], 1);
    assert.equal(updated['personalReminders.unansweredAutoPauseThreshold'], 4);
  });
});
