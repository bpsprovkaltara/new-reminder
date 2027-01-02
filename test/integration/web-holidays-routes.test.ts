import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_WRITE = `nrk_hol_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_hol_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = 'web-holidays-routes-admin';
const CSRF = 'csrf-holidays-routes';

const holidayDates: string[] = [];
let keyWriteId: string;
let keyReadId: string;

function uniqueHolidayDate(): string {
  const n = holidayDates.length + 1;
  const date = `2099-10-${String(n).padStart(2, '0')}`;
  holidayDates.push(date);
  return date;
}

describe('/api/v1/holidays routes (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: 'holidays-routes@test' } });
    app = await buildWebApp();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'hol-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'hol-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const date of holidayDates.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: date } });
      await prisma.holiday.deleteMany({ where: { date } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'holidays-routes@test'),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminPost(payload: unknown) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/holidays',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  function adminDelete(date: string) {
    return app.inject({
      method: 'DELETE',
      url: `/api/v1/holidays/${date}`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
  }

  test('GET /holidays -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/holidays' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /holidays -> 200 with holidays array and counts envelope', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/holidays', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { holidays: unknown[]; counts: Record<string, unknown> };
    assert.ok(Array.isArray(body.holidays));
    assert.ok(body.counts && typeof body.counts === 'object');
    assert.equal(typeof body.counts.national, 'number');
    assert.equal(typeof body.counts.manual, 'number');
  });

  test('GET /holidays?year= lists every holiday of that year, past dates included', async () => {
    holidayDates.push('2001-01-01', '2001-12-31', '2002-01-01');
    await getPrisma().holiday.createMany({
      data: [
        { date: '2001-01-01', name: 'Lampau', isNational: false },
        { date: '2001-12-31', name: 'Akhir lampau', isNational: true },
        { date: '2002-01-01', name: 'Tahun lain', isNational: false },
      ],
      skipDuplicates: true,
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/holidays?year=2001', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { holidays: Array<{ date: string }> };
    assert.deepEqual(body.holidays.map((h) => h.date), ['2001-01-01', '2001-12-31']);

    const upcoming = await app.inject({ method: 'GET', url: '/api/v1/holidays', headers: { 'x-api-key': KEY_READ } });
    assert.ok(!(upcoming.json() as { holidays: Array<{ date: string }> }).holidays.some((h) => h.date.startsWith('2001-')));
  });

  test('GET /holidays?year= -> 400 validation_error for a malformed year', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/holidays?year=20x1', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'validation_error');
  });

  test('POST /holidays -> 403 with write API key (admin-only)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/holidays',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { date: uniqueHolidayDate(), name: 'API blocked' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /holidays -> 403 read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/holidays',
      headers: { 'x-api-key': KEY_READ },
      payload: { date: uniqueHolidayDate(), name: 'read blocked' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /holidays -> 403 admin without CSRF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/holidays',
      cookies: adminCookies(),
      payload: { date: uniqueHolidayDate(), name: 'no csrf' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('POST /holidays -> 400 date_and_name_required', async () => {
    const res = await adminPost({ date: '2099-11-01' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'date_and_name_required');
  });

  test('POST /holidays -> 400 validation_error for bad date pattern', async () => {
    const res = await adminPost({ date: 'not-a-date', name: 'Bad' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'validation_error');
  });

  test('POST /holidays success writes holiday_upsert audit', async () => {
    const date = uniqueHolidayDate();
    const res = await adminPost({ date, name: 'Hari uji', isNational: false });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: date, action: 'holiday_upsert' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    assert.equal((audit?.metadata as { name: string }).name, 'Hari uji');
  });

  test('POST /holidays upserts same date (idempotent, second audit)', async () => {
    const date = uniqueHolidayDate();
    const first = await adminPost({ date, name: 'Versi 1' });
    assert.equal(first.statusCode, 200);
    const second = await adminPost({ date, name: 'Versi 2', isNational: true });
    assert.equal(second.statusCode, 200);
    const row = await getPrisma().holiday.findUnique({ where: { date } });
    assert.equal(row?.name, 'Versi 2');
    assert.equal(row?.isNational, true);
    const audits = await getPrisma().adminAuditLog.count({ where: { targetId: date, action: 'holiday_upsert' } });
    assert.equal(audits, 2);
  });

  test('DELETE /holidays/:date -> 403 with API key', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/holidays/2099-12-01',
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('DELETE /holidays/:date -> 404', async () => {
    const res = await adminDelete('2099-12-31');
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /holidays/:date success writes holiday_delete audit', async () => {
    const date = uniqueHolidayDate();
    await adminPost({ date, name: 'To delete' });
    const res = await adminDelete(date);
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: date, action: 'holiday_delete' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    holidayDates.splice(holidayDates.indexOf(date), 1);
    assert.equal(await getPrisma().holiday.count({ where: { date } }), 0);
  });
});