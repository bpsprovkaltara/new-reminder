import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';

import { buildWebApp, type WebApp } from './support/web-app';
import { env } from '../../src/config/env';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import { createOperationalSettingsStore, operationalSettings } from '../../src/services/operational-settings.service';

const RUN = Date.now();
const KEY_READ = `nrk_settings_r_${RUN}_000000000000000000`;
const KEY_WRITE = `nrk_settings_w_${RUN}_000000000000000000`;
const ADMIN_ID = `settings-routes-admin-${RUN}`;
const CSRF = `csrf-settings-routes-${RUN}`;
const WEBHOOK_URL = 'https://8.8.8.8/hooks/SECRET-TOKEN-123';

let keyReadId: string;
let keyWriteId: string;

describe('/api/v1/settings routes (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'settings@test' } });
    app = await buildWebApp();
    const prisma = getPrisma();
    const r = await prisma.apiKey.create({
      data: { name: 'settings-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    const w = await prisma.apiKey.create({
      data: { name: 'settings-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    keyReadId = r.id;
    keyWriteId = w.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'ops.' } } });
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    operationalSettings.invalidateLocal(); // rows were removed behind the store's back
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyReadId, keyWriteId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  const cookies = () => ({ [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'settings@test'), [COOKIE_CSRF]: CSRF });

  function patch(settings: Record<string, unknown>, opts: { csrf?: boolean } = {}) {
    return app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      cookies: cookies(),
      headers: opts.csrf === false ? {} : { 'x-csrf-token': CSRF },
      payload: { settings },
    });
  }

  test('GET -> 401 anonymous and 403 for API keys (admin-only)', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/v1/settings' });
    assert.equal(anon.statusCode, 401);
    const key = await app.inject({ method: 'GET', url: '/api/v1/settings', headers: { 'x-api-key': KEY_READ } });
    assert.equal(key.statusCode, 403);
    const write = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { settings: { 'botHealth.minOutageMinutes': 5 } },
    });
    assert.equal(write.statusCode, 403);
  });

  test('GET returns the documented defaults and read-only status flags', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { settings: Record<string, unknown>; status: Record<string, unknown> };
    assert.equal(body.settings['botHealth.reportMode'], 'daily');
    assert.equal(body.settings['botHealth.reportTime'], '06:00');
    assert.equal(body.settings['botHealth.minOutageMinutes'], 30);
    assert.equal(typeof body.settings['externalSync.holidaySyncEnabled'], 'boolean');
    assert.equal(typeof body.status.menaraSyncConfigured, 'boolean');
  });

  test('GET never exposes infrastructure secrets', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(res.statusCode, 200);
    for (const secret of [env.WEB_JWT_ACCESS_SECRET, env.DATABASE_URL, env.REDIS_URL, env.MENARA_API_KEY, env.NOTIFY_WEBHOOK_SECRET]) {
      if (secret.trim()) assert.equal(res.body.includes(secret), false);
    }
    for (const name of ['DATABASE_URL', 'REDIS_URL', 'WEB_JWT_ACCESS_SECRET', 'MENARA_API_KEY', 'BAILEYS']) {
      assert.equal(res.body.includes(name), false, name);
    }
  });

  test('PATCH rejects infrastructure secrets and unknown keys without writing anything', async () => {
    for (const key of ['DATABASE_URL', 'WEB_JWT_ACCESS_SECRET', 'MENARA_API_KEY', 'REDIS_URL', 'botHealth.nope']) {
      const res = await patch({ [key]: 'x', 'botHealth.minOutageMinutes': 12 });
      assert.equal(res.statusCode, 400, key);
      assert.equal(res.json().error, 'unknown_setting');
      assert.equal(res.json().key, key);
    }
    assert.equal(await getPrisma().setting.count({ where: { key: { startsWith: 'ops.' } } }), 0);
  });

  test('PATCH requires CSRF for an admin session', async () => {
    const res = await patch({ 'botHealth.minOutageMinutes': 5 }, { csrf: false });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('PATCH validates values', async () => {
    const cases: Array<Record<string, unknown>> = [
      { 'botHealth.reportMode': 'hourly' },
      { 'botHealth.reportTime': '25:00' },
      { 'botHealth.reportIntervalHours': 0 },
      { 'botHealth.minOutageMinutes': -1 },
      { 'botHealth.minOutageMinutes': '30' },
      { 'externalSync.holidaySyncEnabled': 'yes' },
    ];
    for (const c of cases) {
      const res = await patch(c);
      assert.equal(res.statusCode, 400, JSON.stringify(c));
      assert.equal(res.json().error, 'invalid_setting');
    }
  });

  test('PATCH persists to PostgreSQL, audits actor and changed keys, and GET reflects it', async () => {
    const res = await patch({
      'botHealth.reportMode': 'interval_hours',
      'botHealth.reportIntervalHours': 4,
      'botHealth.minOutageMinutes': 0,
      'externalSync.holidaySyncEnabled': true,
      'externalSync.holidaySyncTime': '04:30',
    });
    assert.equal(res.statusCode, 200, res.body);
    const out = res.json() as { changedKeys: string[]; settings: Record<string, unknown> };
    assert.deepEqual([...out.changedKeys].sort(), [
      'botHealth.minOutageMinutes',
      'botHealth.reportIntervalHours',
      'botHealth.reportMode',
      'externalSync.holidaySyncEnabled',
      'externalSync.holidaySyncTime',
    ]);
    assert.equal(out.settings['botHealth.reportMode'], 'interval_hours');

    const row = await getPrisma().setting.findUnique({ where: { key: 'ops.botHealth.reportIntervalHours' } });
    assert.equal(row?.value, '4');

    const audit = await getPrisma().adminAuditLog.findFirst({ where: { actorAdminId: ADMIN_ID, action: 'settings_update' } });
    assert.ok(audit, 'audit row written');
    const meta = audit.metadata as { changedKeys: string[]; changes: Record<string, { from: unknown; to: unknown }> };
    assert.equal(meta.changedKeys.length, 5);
    assert.deepEqual(meta.changes['botHealth.minOutageMinutes'], { from: 30, to: 0 });

    const get = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(get.json().settings['externalSync.holidaySyncTime'], '04:30');
  });

  test('PATCH with an unchanged value reports no changed keys and writes no audit row', async () => {
    const res = await patch({ 'botHealth.minOutageMinutes': 30 });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().changedKeys, []);
    const audit = await getPrisma().adminAuditLog.count({ where: { actorAdminId: ADMIN_ID, action: 'settings_update' } });
    assert.equal(audit, 0);
  });

  test('the operator alert webhook URL is SSRF-guarded, write-only, and redacted in audit logs', async () => {
    for (const url of ['http://169.254.169.254/latest', 'http://127.0.0.1/x', 'ftp://example.com/x', 'https://user:pw@8.8.8.8/x']) {
      const bad = await patch({ 'botHealth.alertWebhookUrl': url });
      assert.equal(bad.statusCode, 400, url);
      assert.equal(bad.json().error, 'invalid_setting');
    }

    const ok = await patch({ 'botHealth.alertWebhookUrl': WEBHOOK_URL });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.body.includes('SECRET-TOKEN-123'), false);
    assert.equal(ok.json().secrets['botHealth.alertWebhookUrl'].configured, true);

    const get = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(get.body.includes('SECRET-TOKEN-123'), false);
    assert.equal(get.json().secrets['botHealth.alertWebhookUrl'].configured, true);
    assert.equal(get.json().settings['botHealth.alertWebhookUrl'], undefined);

    const audit = await getPrisma().adminAuditLog.findFirst({ where: { actorAdminId: ADMIN_ID, action: 'settings_update' } });
    assert.equal(JSON.stringify(audit?.metadata).includes('SECRET-TOKEN-123'), false);

    const cleared = await patch({ 'botHealth.alertWebhookUrl': '' });
    assert.equal(cleared.json().secrets['botHealth.alertWebhookUrl'].configured, false);
  });

  test('a save is visible to another process within seconds, without a restart', async () => {
    // A second store stands in for the scheduler/worker process: same database and Redis, own memory.
    const otherProcess = createOperationalSettingsStore({ revalidateMs: 0 });
    assert.equal(await otherProcess.get('botHealth.minOutageMinutes'), 30);

    const res = await patch({ 'botHealth.minOutageMinutes': 45 });
    assert.equal(res.statusCode, 200, res.body);

    assert.equal(await otherProcess.get('botHealth.minOutageMinutes'), 45);
  });

  test('POST /holidays/sync runs a manual sync as an admin and audits it', async () => {
    const year = new Date().getFullYear();
    const fetchMock = vi.fn(async (url: string | URL) => {
      const y = Number(new URL(String(url)).searchParams.get('year'));
      return new Response(JSON.stringify([{ date: `${y}-08-17`, name: 'Hari Kemerdekaan' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const anon = await app.inject({ method: 'POST', url: '/api/v1/holidays/sync' });
    assert.equal(anon.statusCode, 401);
    const viaKey = await app.inject({ method: 'POST', url: '/api/v1/holidays/sync', headers: { 'x-api-key': KEY_WRITE } });
    assert.equal(viaKey.statusCode, 403);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/holidays/sync',
      cookies: cookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().ok, true);
    assert.equal(res.json().count, 2);
    assert.ok(await getPrisma().holiday.findFirst({ where: { date: `${year}-08-17` } }));
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { actorAdminId: ADMIN_ID, action: 'holiday_sync' } });
    assert.ok(audit);

    await getPrisma().holiday.deleteMany({ where: { date: { in: [`${year}-08-17`, `${year + 1}-08-17`] } } });
  });

  test('GET/PATCH supports Anti-Ban & Wave Pool settings and enforces globalMaxDelayMs >= globalMinDelayMs', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(initial.statusCode, 200, initial.body);
    const s = (initial.json() as { settings: Record<string, unknown> }).settings;
    assert.equal(s['antiBan.waveCapacity'], 20);
    assert.equal(s['antiBan.globalMinDelayMs'], 4000);
    assert.equal(s['antiBan.globalMaxDelayMs'], 8000);
    assert.equal(s['antiBan.reachoutBlockTtlHours'], 24);
    assert.equal(typeof s['antiBan.blastSkipColdContacts'], 'boolean');

    // Reject max < min without writing anything.
    const invalidRange = await patch({
      'antiBan.globalMinDelayMs': 9000,
      'antiBan.globalMaxDelayMs': 5000,
    });
    assert.equal(invalidRange.statusCode, 400, invalidRange.body);
    assert.equal(invalidRange.json().error, 'invalid_setting');
    assert.equal(invalidRange.json().key, 'antiBan.globalMaxDelayMs');

    const updated = await patch({
      'antiBan.waveCapacity': 15,
      'antiBan.globalMinDelayMs': 5000,
      'antiBan.globalMaxDelayMs': 9000,
      'antiBan.perPhoneMinMs': 2500,
      'antiBan.perPhoneJitterMs': 1500,
      'antiBan.perPhoneTrustedMinMs': 800,
      'antiBan.perPhoneTrustedJitterMs': 400,
      'antiBan.blastMaxRecipients': 60,
      'antiBan.blastSkipColdContacts': false,
      'antiBan.reachoutBlockTtlHours': 48,
    });
    assert.equal(updated.statusCode, 200, updated.body);
    const after = (updated.json() as { settings: Record<string, unknown> }).settings;
    assert.equal(after['antiBan.waveCapacity'], 15);
    assert.equal(after['antiBan.globalMinDelayMs'], 5000);
    assert.equal(after['antiBan.globalMaxDelayMs'], 9000);
    assert.equal(after['antiBan.perPhoneTrustedMinMs'], 800);
    assert.equal(after['antiBan.blastMaxRecipients'], 60);
    assert.equal(after['antiBan.blastSkipColdContacts'], false);
    assert.equal(after['antiBan.reachoutBlockTtlHours'], 48);
  });

  test('GET/PATCH supports Schedules & Mute Policy settings and validates values', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(initial.statusCode, 200, initial.body);
    const s = (initial.json() as { settings: Record<string, unknown> }).settings;
    assert.equal(s['schedules.muteApprovalPolicy'], 'auto_approve');
    assert.equal(s['schedules.maxSelfServiceMuteDays'], 14);
    assert.equal(s['schedules.reminderSlaMinutes'], env.REMINDER_SLA_MINUTES);

    for (const bad of [
      { 'schedules.muteApprovalPolicy': 'manual' },
      { 'schedules.maxSelfServiceMuteDays': 0 },
      { 'schedules.maxSelfServiceMuteDays': 91 },
      { 'schedules.reminderSlaMinutes': 0 },
    ]) {
      const res = await patch(bad);
      assert.equal(res.statusCode, 400, JSON.stringify(bad));
      assert.equal(res.json().error, 'invalid_setting');
    }

    const updated = await patch({
      'schedules.muteApprovalPolicy': 'admin_approval',
      'schedules.maxSelfServiceMuteDays': 7,
      'schedules.reminderSlaMinutes': 30,
    });
    assert.equal(updated.statusCode, 200, updated.body);
    const after = (updated.json() as { settings: Record<string, unknown> }).settings;
    assert.equal(after['schedules.muteApprovalPolicy'], 'admin_approval');
    assert.equal(after['schedules.maxSelfServiceMuteDays'], 7);
    assert.equal(after['schedules.reminderSlaMinutes'], 30);
  });

  test('externalSync.holidayApiUrl returns default, enforces SSRF guard, and persists live changes', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(initial.statusCode, 200);
    assert.equal(initial.json().settings['externalSync.holidayApiUrl'], env.HOLIDAY_API_URL.trim());

    for (const badUrl of ['', 'http://127.0.0.1/api', 'http://169.254.169.254/latest', 'ftp://8.8.8.8/api']) {
      const bad = await patch({ 'externalSync.holidayApiUrl': badUrl });
      assert.equal(bad.statusCode, 400, badUrl);
      assert.equal(bad.json().error, 'invalid_setting');
    }

    const validUrl = 'https://8.8.8.8/holidays/api';
    const updated = await patch({ 'externalSync.holidayApiUrl': validUrl });
    assert.equal(updated.statusCode, 200, updated.body);
    assert.equal(updated.json().settings['externalSync.holidayApiUrl'], validUrl);

    const get = await app.inject({ method: 'GET', url: '/api/v1/settings', cookies: cookies() });
    assert.equal(get.json().settings['externalSync.holidayApiUrl'], validUrl);
  });
});
