import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.MENARA_BASE_URL = 'http://menara-web-trust.test';
  process.env.MENARA_API_KEY = 'web-trust-key';
});

import { buildWebApp, type WebApp } from './support/web-app';
import { disconnectPrisma, getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { COOKIE_ACCESS, COOKIE_CSRF, signAccess } from '../../src/web/auth';
import { closeReminderQueue } from '../../src/queues/reminder-queue';
import { operationalSettings } from '../../src/services/operational-settings.service';
import { uniquePhone } from './support/real-deps';

const RUN = Date.now();
const ADMIN_ID = `web-menara-trust-admin-${RUN}`;
const CSRF = `csrf-menara-trust-${RUN}`;
const stamp = String(RUN).slice(-7);
const mId = (n: number) => `wmtrust-${stamp}-${n}`;

const createdPhones: string[] = [];
const createdMenaraIds: string[] = [];
const originalFetch = globalThis.fetch;

describe('Web API Menara authority, anomalies, sync, and activation invite (Seam 1)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: `menara-trust-${RUN}@test.local` } });
    app = await buildWebApp();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    const prisma = getPrisma();
    for (const phone of createdPhones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    for (const id of createdMenaraIds.splice(0)) {
      await prisma.menaraPegawai.deleteMany({ where: { id } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.setting.deleteMany({
      where: {
        key: {
          in: [
            'menara_sync_cursor',
            'ops.externalSync.menaraAuthorityEnabled',
            'ops.externalSync.menaraSyncIntervalMinutes',
            'ops.trustGate.vcardDisplayName',
            'ops.trustGate.vcardOrg',
          ],
        },
      },
    });
    operationalSettings.invalidateLocal();
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await closeReminderQueue();
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, `menara-trust-${RUN}@test.local`),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminReq(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: adminCookies(),
      headers: method === 'GET' ? {} : { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('POST /users normalizes 08... and +628... to canonical 628... and rejects invalid phones', async () => {
    const canonical = uniquePhone();
    const localZero = `0${canonical.slice(2)}`;
    const plus62 = `+${canonical}`;
    createdPhones.push(canonical);

    const bad = await adminReq('POST', '/api/v1/users', { phone: '12345', name: 'Bad Phone' });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error, 'invalid_phone');

    const res1 = await adminReq('POST', '/api/v1/users', { phone: localZero, name: 'Budi Local' });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.json().phone, canonical);

    // Re-submitting with +62 updates the same canonical record instead of creating a duplicate.
    const res2 = await adminReq('POST', '/api/v1/users', { phone: plus62, name: 'Budi Updated' });
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.json().phone, canonical);

    const prisma = getPrisma();
    assert.equal(await prisma.user.findUnique({ where: { phone: localZero } }), null);
    const saved = await prisma.user.findUniqueOrThrow({ where: { phone: canonical } });
    assert.equal(saved.name, 'Budi Updated');
  });

  test('PATCH and DELETE on Menara-linked users lock name/phone and reject hard-delete while allowing isActive: false', async () => {
    const prisma = getPrisma();
    const empPhone = uniquePhone();
    const pegId = mId(1);
    createdPhones.push(empPhone);
    createdMenaraIds.push(pegId);

    await prisma.menaraPegawai.create({
      data: { id: pegId, nip: '199201012015030001', namaLengkap: 'Pegawai Menara', status: 'AKTIF', nomorHp: empPhone },
    });
    await prisma.user.create({
      data: { phone: empPhone, name: 'Pegawai Menara', role: 'user', isActive: true, contactTrust: 'cold', menaraPegawaiId: pegId },
    });

    // Reject name mutation
    const patchName = await adminReq('PATCH', `/api/v1/users/${empPhone}`, { name: 'Edited Locally' });
    assert.equal(patchName.statusCode, 409);
    assert.deepEqual(patchName.json(), { error: 'menara_managed_field', fields: ['name'] });
    const upsertName = await adminReq('POST', '/api/v1/users', { phone: empPhone, name: 'Edited Locally' });
    assert.equal(upsertName.statusCode, 409);
    assert.deepEqual(upsertName.json(), { error: 'menara_managed_field', fields: ['name'] });

    // Reject phone mutation
    const patchPhone = await adminReq('PATCH', `/api/v1/users/${empPhone}`, { phone: '6281234567890' });
    assert.equal(patchPhone.statusCode, 409);
    assert.deepEqual(patchPhone.json(), { error: 'menara_managed_field', fields: ['phone'] });

    // Reject hard-delete
    const del = await adminReq('DELETE', `/api/v1/users/${empPhone}`);
    assert.equal(del.statusCode, 409);
    assert.equal(del.json().error, 'menara_user_delete_forbidden');

    // Allow deactivation via isActive: false
    const deactivate = await adminReq('PATCH', `/api/v1/users/${empPhone}`, { isActive: false });
    assert.equal(deactivate.statusCode, 200);
    const after = await prisma.user.findUniqueOrThrow({ where: { phone: empPhone } });
    assert.equal(after.isActive, false);
    assert.equal(after.name, 'Pegawai Menara');
  });

  test('GET /users exposes contactTrust and GET /users/menara-anomalies surfaces missingPhone & phoneConflict', async () => {
    const prisma = getPrisma();
    const sharedPhone = uniquePhone();
    const pMissing = mId(2);
    const pOwner = mId(3);
    const pConflict = mId(4);
    createdPhones.push(sharedPhone);
    createdMenaraIds.push(pMissing, pOwner, pConflict);

    await prisma.menaraPegawai.createMany({
      data: [
        { id: pMissing, nip: '19900001', namaLengkap: 'Tanpa HP', status: 'AKTIF', nomorHp: null },
        { id: pOwner, nip: '19900002', namaLengkap: 'Pemilik HP', status: 'AKTIF', nomorHp: sharedPhone },
        { id: pConflict, nip: '19900003', namaLengkap: 'Konflik HP', status: 'AKTIF', nomorHp: `0${sharedPhone.slice(2)}` },
      ],
    });
    await prisma.user.create({
      data: { phone: sharedPhone, name: 'Pemilik HP', role: 'user', contactTrust: 'verified', verifiedAt: new Date(), menaraPegawaiId: pOwner },
    });

    const usersRes = await adminReq('GET', `/api/v1/users?q=${sharedPhone}&trust=verified`);
    assert.equal(usersRes.statusCode, 200);
    assert.equal(usersRes.json().users.length, 1);
    assert.equal(usersRes.json().users[0].contactTrust, 'verified');
    assert.equal(usersRes.json().users[0].menaraPegawaiId, pOwner);

    const anomRes = await adminReq('GET', '/api/v1/users/menara-anomalies');
    assert.equal(anomRes.statusCode, 200);
    const body = anomRes.json();
    const ours = body.anomalies.filter((a: { id: string }) => [pMissing, pConflict].includes(a.id));
    assert.equal(ours.length, 2);
    assert.equal(ours.find((a: { id: string }) => a.id === pMissing).reason, 'missingPhone');
    const conflict = ours.find((a: { id: string }) => a.id === pConflict);
    assert.equal(conflict.reason, 'phoneConflict');
    assert.equal(conflict.conflictUserPhone, sharedPhone);
    assert.equal(conflict.conflictMenaraPegawaiId, pOwner);
  });

  test('POST /menara/sync triggers snapshot/incremental sync and audits it', async () => {
    const newPhone = uniquePhone();
    const pegId = mId(5);
    createdPhones.push(newPhone);
    createdMenaraIds.push(pegId);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              id: pegId,
              nip: '199501012018010001',
              namaLengkap: 'Pegawai Sync Manual',
              jabatan: 'Pranata Komputer',
              unitKerja: { name: 'BPS' },
              nomorHp: newPhone,
              status: 'AKTIF',
              deleted: false,
              updatedAt: new Date().toISOString(),
            },
          ],
          snapshotCursor: '77',
          nextAfterId: null,
          hasMore: false,
        }),
        { status: 200 },
      )) as typeof fetch;

    const res = await adminReq('POST', '/api/v1/menara/sync', {});
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ok, true);
    assert.equal(res.json().summary.counts.created, 1);

    const synced = await getPrisma().user.findUniqueOrThrow({ where: { phone: newPhone } });
    assert.equal(synced.contactTrust, 'cold');
    const audit = await getPrisma().adminAuditLog.findFirstOrThrow({ where: { actorAdminId: ADMIN_ID, action: 'menara_sync' } });
    assert.equal((audit.metadata as { mode: string }).mode, 'snapshot'); // nothing synced yet, so not incremental
  });

  test('POST /menara/sync continues from the stored cursor, unless a snapshot is asked for', async () => {
    await getPrisma().setting.create({ data: { key: 'menara_sync_cursor', value: '5' } });
    const pegawai = {
      id: `menara-snap-${RUN}`, nip: '199001012020121001', namaLengkap: 'Tanpa Nomor',
      nomorHp: null, status: 'AKTIF', deleted: false,
    };
    createdMenaraIds.push(pegawai.id);
    globalThis.fetch = (async (url: string) =>
      Response.json(
        String(url).includes('/snapshot')
          ? { success: true, data: [pegawai], snapshotCursor: '9', nextAfterId: null, hasMore: false }
          : { success: true, data: [], nextCursor: '5', hasMore: false },
      )) as unknown as typeof fetch;
    for (const [payload, mode] of [[undefined, 'incremental'], [{ mode: 'snapshot' }, 'snapshot']] as const) {
      const res = await adminReq('POST', '/api/v1/menara/sync', payload);
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().summary.mode, mode);
    }
  });

  test('POST /menara/sync needs no body and names what went wrong at Menara', async () => {
    globalThis.fetch = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    for (const payload of [undefined, { mode: 'snapshot' }]) {
      const res = await adminReq('POST', '/api/v1/menara/sync', payload);
      assert.equal(res.statusCode, 502);
      assert.deepEqual(res.json(), { error: 'menara_sync_failed', code: 'HTTP_ERROR' });
    }
  });

  test('POST /users/:phone/activation-invite queues invite for Cold user and rejects Verified user', async () => {
    const prisma = getPrisma();
    const coldPhone = uniquePhone();
    const verifiedPhone = uniquePhone();
    createdPhones.push(coldPhone, verifiedPhone);

    await prisma.user.createMany({
      data: [
        { phone: coldPhone, name: 'Cold User', role: 'user', isActive: true, contactTrust: 'cold' },
        { phone: verifiedPhone, name: 'Verified User', role: 'user', isActive: true, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });

    const okRes = await adminReq('POST', `/api/v1/users/${coldPhone}/activation-invite`, {});
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.json().queued, true);

    const conflictRes = await adminReq('POST', `/api/v1/users/${verifiedPhone}/activation-invite`, {});
    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.json().error, 'already_verified');
  });

  test('PATCH /settings updates Menara authority and Trust Gate vCard settings', async () => {
    const res = await adminReq('PATCH', '/api/v1/settings', {
      settings: {
        'externalSync.menaraAuthorityEnabled': false,
        'externalSync.menaraSyncIntervalMinutes': 30,
        'trustGate.vcardDisplayName': 'BPS Custom Bot',
        'trustGate.vcardOrg': 'BPS Kaltara',
      },
    });
    assert.equal(res.statusCode, 200);
    const s = res.json().settings;
    assert.equal(s['externalSync.menaraAuthorityEnabled'], false);
    assert.equal(s['externalSync.menaraSyncIntervalMinutes'], 30);
    assert.equal(s['trustGate.vcardDisplayName'], 'BPS Custom Bot');
    assert.equal(s['trustGate.vcardOrg'], 'BPS Kaltara');
  });
});
