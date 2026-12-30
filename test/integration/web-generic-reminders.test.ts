import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const ADMIN_ID = 'web-generic-reminders-admin';
const CSRF = 'csrf-generic-reminders';
const reminderIds: string[] = [];

describe('Generic Reminder Engine & Operational Settings HTTP API (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'generic-reminders@test' } });
    app = await buildWebApp();
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of reminderIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: id } });
      await prisma.reminderDefinition.deleteMany({ where: { id } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.schedules.default' } } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function remId(suffix: string): string {
    const id = `genrem_${RUN}_${suffix}`;
    reminderIds.push(id);
    return id;
  }

  function adminReq(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: { [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'generic-reminders@test'), [COOKIE_CSRF]: CSRF },
      headers: method === 'GET' ? {} : { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('creates and reads once, weekly, and monthly reminders with ackMode, followupStrategy, templates, and exception flags', async () => {
    const onceId = remId('once');
    const monthlyId = remId('monthly');
    const weeklyId = remId('weekly');

    // 1. Once schedule with ackMode='none' and exception flags
    const rOnce = await adminReq('POST', '/api/v1/reminders', {
      id: onceId,
      title: 'Rapat Evaluasi Kuartal',
      time: '09:30',
      scheduleType: 'once',
      onceDate: '2026-12-30',
      messageTemplate: 'Halo *{name}*, rapat evaluasi dimulai pukul 09:30.',
      ackMode: 'none',
      followupStrategy: 'none',
      target: 'all_active',
      maxFollowups: 0,
      respectHolidays: false,
      respectWorkingDays: false,
      respectMute: false,
    });
    assert.equal(rOnce.statusCode, 200, rOnce.body);

    const gOnce = await adminReq('GET', `/api/v1/reminders/${onceId}`);
    assert.equal(gOnce.statusCode, 200);
    const onceData = gOnce.json().reminder;
    assert.equal(onceData.scheduleType, 'once');
    assert.equal(onceData.onceDate, '2026-12-30');
    assert.equal(onceData.ackMode, 'none');
    assert.equal(onceData.followupStrategy, 'none');
    assert.equal(onceData.respectHolidays, false);
    assert.equal(onceData.respectWorkingDays, false);
    assert.equal(onceData.respectMute, false);

    // 2. Monthly schedule with last_workday, periodic follow-up, keyword ack, custom templates
    const rMonthly = await adminReq('POST', '/api/v1/reminders', {
      id: monthlyId,
      title: 'Laporan Bulanan',
      time: '14:00',
      scheduleType: 'monthly',
      monthlyDayRule: 'last_workday',
      messageTemplate: 'Halo *{name}*, mohon unggah *{title}*.',
      followupTemplate: 'Susulan [{count}/{max}] untuk *{title}*, *{name}*.',
      confirmedTemplate: 'Terima kasih *{name}*, *{title}* tercatat pada {time}.',
      ackMode: 'keyword',
      ackKeywords: ['sudah', 'unggah'],
      followupStrategy: 'periodic',
      followupIntervalMinutes: 20,
      target: 'all_active',
      maxFollowups: 3,
      respectHolidays: true,
      respectWorkingDays: false,
      respectMute: true,
    });
    assert.equal(rMonthly.statusCode, 200, rMonthly.body);

    const gMonthly = await adminReq('GET', `/api/v1/reminders/${monthlyId}`);
    assert.equal(gMonthly.statusCode, 200);
    const monthlyData = gMonthly.json().reminder;
    assert.equal(monthlyData.scheduleType, 'monthly');
    assert.equal(monthlyData.monthlyDayRule, 'last_workday');
    assert.equal(monthlyData.ackMode, 'keyword');
    assert.deepEqual(monthlyData.ackKeywords, ['sudah', 'unggah']);
    assert.equal(monthlyData.followupStrategy, 'periodic');
    assert.equal(monthlyData.followupIntervalMinutes, 20);
    assert.equal(monthlyData.followupTemplate, 'Susulan [{count}/{max}] untuk *{title}*, *{name}*.');
    assert.equal(monthlyData.confirmedTemplate, 'Terima kasih *{name}*, *{title}* tercatat pada {time}.');
    assert.equal(monthlyData.respectWorkingDays, false);

    // 3. Weekly schedule with progressive custom intervals and PATCH update
    const rWeekly = await adminReq('POST', '/api/v1/reminders', {
      id: weeklyId,
      title: 'Cek Daftar Tugas',
      time: '08:00',
      scheduleType: 'weekly',
      days: [1, 3, 5],
      messageTemplate: 'Halo *{name}*, periksa daftar tugas.',
      ackMode: 'any_reply',
      followupStrategy: 'progressive',
      followupIntervals: [10, 20, 40],
      target: 'all_active',
      maxFollowups: 3,
    });
    assert.equal(rWeekly.statusCode, 200, rWeekly.body);

    const pWeekly = await adminReq('PATCH', `/api/v1/reminders/${weeklyId}`, {
      monthlyDayRule: 'first_workday',
      scheduleType: 'monthly',
      followupIntervals: [5, 15],
    });
    assert.equal(pWeekly.statusCode, 200, pWeekly.body);

    const gWeekly = await adminReq('GET', `/api/v1/reminders/${weeklyId}`);
    assert.equal(gWeekly.json().reminder.scheduleType, 'monthly');
    assert.equal(gWeekly.json().reminder.monthlyDayRule, 'first_workday');
    assert.deepEqual(gWeekly.json().reminder.followupIntervals, [5, 15]);
  });

  test('validates schedule-specific fields, ackKeywords, and followupIntervals', async () => {
    const id = remId('invalid');

    const noOnceDate = await adminReq('POST', '/api/v1/reminders', {
      id,
      title: 'Missing Once Date',
      time: '09:00',
      scheduleType: 'once',
      messageTemplate: 'Hi',
    });
    assert.equal(noOnceDate.statusCode, 400);

    const badMonthly = await adminReq('POST', '/api/v1/reminders', {
      id,
      title: 'Bad Monthly Rule',
      time: '09:00',
      scheduleType: 'monthly',
      monthlyDayRule: '32',
      messageTemplate: 'Hi',
    });
    assert.equal(badMonthly.statusCode, 400);

    const emptyKeywords = await adminReq('POST', '/api/v1/reminders', {
      id,
      title: 'Empty Keywords',
      time: '09:00',
      scheduleType: 'weekly',
      days: [1],
      messageTemplate: 'Hi',
      ackMode: 'keyword',
      ackKeywords: [],
    });
    assert.equal(emptyKeywords.statusCode, 400);

    const emptyProgressive = await adminReq('POST', '/api/v1/reminders', {
      id,
      title: 'Empty Progressive',
      time: '09:00',
      scheduleType: 'weekly',
      days: [1],
      messageTemplate: 'Hi',
      followupStrategy: 'progressive',
      followupIntervals: [],
    });
    assert.equal(emptyProgressive.statusCode, 400);
  });

  test('exposes and updates global reminder defaults in /api/v1/settings', async () => {
    const getBefore = await adminReq('GET', '/api/v1/settings');
    assert.equal(getBefore.statusCode, 200);
    const before = getBefore.json().settings;
    assert.equal(before['schedules.defaultAckMode'], 'any_reply');
    assert.equal(before['schedules.defaultFollowupStrategy'], 'progressive');
    assert.ok(!String(before['schedules.defaultFollowupTemplate']).toLowerCase().includes('absen'));
    assert.ok(!String(before['schedules.defaultFollowupTemplate']).includes('Balas *1*'));
    assert.ok(!String(before['schedules.defaultConfirmedTemplate']).toLowerCase().includes('absen'));

    const patch = await adminReq('PATCH', '/api/v1/settings', {
      settings: {
        'schedules.defaultAckMode': 'keyword',
        'schedules.defaultAckKeywords': ['siap', 'done'],
        'schedules.defaultFollowupStrategy': 'periodic',
        'schedules.defaultFollowupIntervalMinutes': 12,
        'schedules.defaultFollowupIntervals': [5, 10, 20],
        'schedules.defaultMaxFollowups': 2,
        'schedules.defaultFollowupTemplate': 'Pengingat ulang [{count}/{max}] *{title}* untuk *{name}*.',
        'schedules.defaultConfirmedTemplate': 'Sip *{name}*, *{title}* selesai!',
      },
    });
    assert.equal(patch.statusCode, 200, patch.body);
    const updated = patch.json().settings;
    assert.equal(updated['schedules.defaultAckMode'], 'keyword');
    assert.deepEqual(updated['schedules.defaultAckKeywords'], ['siap', 'done']);
    assert.equal(updated['schedules.defaultFollowupStrategy'], 'periodic');
    assert.equal(updated['schedules.defaultFollowupIntervalMinutes'], 12);
    assert.deepEqual(updated['schedules.defaultFollowupIntervals'], [5, 10, 20]);
    assert.equal(updated['schedules.defaultMaxFollowups'], 2);
  });
});
