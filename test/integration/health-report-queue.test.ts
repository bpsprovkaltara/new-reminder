import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { configure } from '../../src/config/time';
import { defaults } from '../../src/config/defaults';
import * as db from '../../src/db/database';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { _test as schedulerTest } from '../../src/modules/scheduler';
import {
  closeReminderQueue,
  getReminderQueue,
  _test as queueTest,
  type ReminderJobPayload,
} from '../../src/queues/reminder-queue';
import { setSendMessageOverride } from '../../src/modules/whatsapp/outbound';
import { waState } from '../../src/modules/whatsapp/state';

const RUN = Date.now();
const ADMIN_PHONE = `6289900${String(RUN).slice(-6)}`;

describe('scheduled bot health report queue & live sync settings (integration)', () => {
  beforeAll(async () => {
    const prisma = getPrisma();
    await prisma.user.upsert({
      where: { phone: ADMIN_PHONE },
      create: { phone: ADMIN_PHONE, name: 'Health Admin', role: 'admin', isActive: true },
      update: { role: 'admin', isActive: true },
    });
  });

  afterEach(async () => {
    const prisma = getPrisma();
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.' } } });
    operationalSettings.invalidateLocal();
    schedulerTest.resetHealthReportState();
    const queue = getReminderQueue();
    await queue.obliterate({ force: true });
    setSendMessageOverride(null);
    waState.isReady = false;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await getPrisma().user.deleteMany({ where: { phone: ADMIN_PHONE } });
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('mode=off never enqueues a health report', async () => {
    await operationalSettings.update({ 'botHealth.reportMode': 'off', 'botHealth.reportTime': '06:00' });
    configure({ date: '2026-09-10', day: '4', time: '06:00' });

    await schedulerTest.processDailyOperations('06:00');
    const jobs = await getReminderQueue().getJobs(['waiting', 'prioritized', 'delayed', 'active']);
    assert.equal(jobs.filter((j) => j.data.kind === 'health_report').length, 0);
  });

  test('mode=daily enqueues a deduplicated health_report job onto the outbound worker queue at configured HH:MM', async () => {
    await operationalSettings.update({ 'botHealth.reportMode': 'daily', 'botHealth.reportTime': '07:15' });
    configure({ date: '2026-09-10', day: '4', time: '07:14' });

    await schedulerTest.processDailyOperations('07:14');
    let jobs = await getReminderQueue().getJobs(['waiting', 'prioritized', 'delayed', 'active']);
    assert.equal(jobs.filter((j) => j.data.kind === 'health_report').length, 0);

    configure({ date: '2026-09-10', day: '4', time: '07:15' });
    await schedulerTest.processDailyOperations('07:15');
    // Second tick in the same slot must not duplicate.
    await schedulerTest.processDailyOperations('07:15');

    jobs = await getReminderQueue().getJobs(['waiting', 'prioritized', 'delayed', 'active']);
    const healthJobs = jobs.filter((j) => j.data.kind === 'health_report');
    assert.equal(healthJobs.length, 1);
    const payload = healthJobs[0]!.data;
    assert.equal(payload.kind, 'health_report');
    assert.equal(payload.date, '2026-09-10');
    assert.match(payload.report, /2026-09-10/);
  });

  test('mode=interval_hours enqueues at exact N-hour boundaries only', async () => {
    await operationalSettings.update({
      'botHealth.reportMode': 'interval_hours',
      'botHealth.reportIntervalHours': 4,
    });

    for (const [time, shouldEnqueue] of [
      ['04:00', true],
      ['04:01', false],
      ['06:00', false],
      ['08:00', true],
    ] as const) {
      configure({ date: '2026-09-11', day: '5', time });
      await schedulerTest.processDailyOperations(time);
      const jobs = await getReminderQueue().getJobs(['waiting', 'prioritized', 'delayed', 'active']);
      const healthJobs = jobs.filter((j) => j.data.kind === 'health_report');
      if (shouldEnqueue) {
        assert.ok(
          healthJobs.some((j) => j.data.kind === 'health_report' && j.data.slotKey.includes(time)),
          `expected health report at ${time}`,
        );
      } else {
        assert.equal(
          healthJobs.some((j) => j.data.kind === 'health_report' && j.data.slotKey.includes(time)),
          false,
          `did not expect health report at ${time}`,
        );
      }
    }
  });

  test('worker processes health_report job and delivers to admin phones via WhatsApp transport', async () => {
    const sent: Array<{ phone: string; text: string }> = [];
    waState.isReady = true;
    setSendMessageOverride(async (phone, content) => {
      sent.push({ phone, text: String(content) });
      return { key: { id: 'wa-health-1' } };
    });

    await operationalSettings.update({ 'botHealth.reportMode': 'daily', 'botHealth.reportTime': '06:00' });
    configure({ date: '2026-09-12', day: '6', time: '06:00' });
    await schedulerTest.processDailyOperations('06:00');

    const jobs = await getReminderQueue().getJobs(['waiting', 'prioritized', 'delayed', 'active']);
    const job = jobs.find((j) => j.data.kind === 'health_report');
    assert.ok(job, 'expected queued health_report job');

    await queueTest.processReminderJob(job as never);

    const deliveredToAdmin = sent.filter((m) => m.phone === ADMIN_PHONE);
    assert.equal(deliveredToAdmin.length, 1);
    assert.match(deliveredToAdmin[0]!.text, /2026-09-12/);
    assert.match(deliveredToAdmin[0]!.text, /WhatsApp: connected/);
  });

  test('worker throws when WhatsApp is not ready and skips expired health_report jobs', async () => {
    const sent: Array<{ phone: string; text: string }> = [];
    setSendMessageOverride(async (phone, content) => {
      sent.push({ phone, text: String(content) });
      return { key: { id: 'wa-health-2' } };
    });

    const payload: ReminderJobPayload = {
      kind: 'health_report',
      date: '2026-09-12',
      slotKey: 'daily:2026-09-12:06:00',
      report: defaults.MESSAGES.DAILY_HEALTH_REPORT.replace('{date}', '2026-09-12'),
      expiresAtMs: Date.now() + 60_000,
    };

    waState.isReady = false;
    await assert.rejects(
      () => queueTest.processReminderJob({ id: 'hr-1', data: payload } as never),
      /WhatsApp not ready/,
    );
    assert.equal(sent.length, 0);

    waState.isReady = true;
    await queueTest.processReminderJob({
      id: 'hr-expired',
      data: { ...payload, expiresAtMs: Date.now() - 1000 },
    } as never);
    assert.equal(sent.length, 0);
  });

  test('live externalSync holiday settings control scheduled holiday sync time and toggle', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const y = Number(new URL(String(url)).searchParams.get('year'));
      return new Response(JSON.stringify([{ date: `${y}-08-17`, name: 'Hari Kemerdekaan' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await operationalSettings.update({
        'externalSync.holidaySyncEnabled': false,
        'externalSync.holidaySyncTime': '04:15',
      });
      configure({ date: '2026-09-13', day: '0', time: '04:15' });
      await schedulerTest.processDailyOperations('04:15');
      assert.equal(fetchMock.mock.calls.length, 0);

      await operationalSettings.update({ 'externalSync.holidaySyncEnabled': true });
      await schedulerTest.processDailyOperations('04:15');
      assert.ok(fetchMock.mock.calls.length >= 1);
      const saved = await db.isHoliday(`${new Date().getFullYear()}-08-17`);
      assert.equal(saved, true);
    } finally {
      vi.unstubAllGlobals();
      const y = new Date().getFullYear();
      await getPrisma().holiday.deleteMany({ where: { date: { in: [`${y}-08-17`, `${y + 1}-08-17`] } } });
    }
  });
});
