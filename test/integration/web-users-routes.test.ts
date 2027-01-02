import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import { closeReminderQueue, getReminderQueue } from '../../src/queues/reminder-queue';

const RUN = Date.now();
const KEY_WRITE = `nrk_users_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_users_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = `web-users-routes-admin-${RUN}`;
const CSRF = `csrf-users-routes-${RUN}`;

const phones: string[] = [];
const menaraIds: string[] = [];
let keyWriteId: string;
let keyReadId: string;

describe('/api/v1/users routes (integration, excludes role-only web-users-role.test)', () => {
  let app: WebApp;

  beforeAll(async () => {
    await getPrisma().adminUser.create({ data: { id: ADMIN_ID, email: `users-routes-${RUN}@test.local` } });
    app = await buildWebApp();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'users-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'users-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const phone of phones.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    for (const id of menaraIds.splice(0)) {
      await prisma.menaraPegawai.deleteMany({ where: { id } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.adminAuditLog.deleteMany({ where: { actorApiKeyId: keyWriteId } });
  });

  afterAll(async () => {
    await getPrisma().adminUser.deleteMany({ where: { id: ADMIN_ID } });
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await closeReminderQueue();
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  async function seedUser(name = 'Users Route', role: 'user' | 'admin' = 'user'): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, name, role);
    return phone;
  }

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, `users-routes-${RUN}@test.local`),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminWrite(method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  test('GET /users -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/users' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /users -> 200 with read API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/users', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().users));
  });

  test('POST /users -> 403 read-only API key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_READ },
      payload: { phone: uniquePhone(), name: 'X' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('POST /users -> 400 phone_name_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone: uniquePhone() },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phone_name_required');
  });

  test('POST /users via API key upserts user and user_upsert audit', async () => {
    const phone = uniquePhone();
    phones.push(phone);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone, name: 'Baru' },
    });
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_upsert' },
    });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
  });

  test('POST /users admin -> 403 without CSRF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      cookies: adminCookies(),
      payload: { phone: uniquePhone(), name: 'Admin No CSRF' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'csrf_required');
  });

  test('PATCH /users/:phone -> 404', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${uniquePhone()}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'Nope' },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('PATCH /users/:phone -> 400 validation_error for bad time', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { reminderPagi: '25:99' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'validation_error');
  });

  test('PATCH /users/:phone success user_patch audit', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'Diubah', isActive: false },
    });
    assert.equal(res.statusCode, 200, res.body);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_patch' },
    });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.isActive, false);
  });

  test('DELETE /users/:phone -> 404', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${uniquePhone()}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /users/:phone success user_delete audit', async () => {
    const phone = await seedUser();
    const res = await adminWrite('DELETE', `/api/v1/users/${encodeURIComponent(phone)}`);
    assert.equal(res.statusCode, 200);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: phone, action: 'user_delete' },
    });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    phones.splice(phones.indexOf(phone), 1);
    assert.equal(await getPrisma().user.count({ where: { phone } }), 0);
  });

  test('POST /users/bulk -> 400 csv_required', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: '   ' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'csv_required');
  });

  function bulkPhone(seq: number): string {
    return `62899${String(RUN).slice(-5)}${String(seq).padStart(3, '0')}`;
  }

  test('GET /users clamps take and skip query params', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/users?take=999&skip=-3&q=',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().users));
    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/users?take=abc&skip=xyz',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(bad.statusCode, 200);
  });

  test('POST /users with role via API key -> 403', async () => {
    const phone = uniquePhone();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phone, name: 'Role Key', role: 'admin' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
    assert.equal(await getPrisma().user.count({ where: { phone } }), 0);
  });

  test('POST /users admin can set role', async () => {
    const phone = uniquePhone();
    phones.push(phone);
    const res = await adminWrite('POST', '/api/v1/users', { phone, name: 'Admin Role', role: 'admin' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await getPrisma().user.findUnique({ where: { phone } }))?.role, 'admin');
  });

  test('PATCH /users/:phone role via API key -> 403', async () => {
    const phone = await seedUser();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${phone}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { role: 'admin' },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, 'forbidden');
  });

  test('PATCH /users/:phone writes pagi, sore, hariKerja string, and maxFollowups', async () => {
    const phone = await seedUser();
    const res = await adminWrite('PATCH', `/api/v1/users/${phone}`, {
      reminderPagi: '07:10',
      reminderSore: '16:40',
      hariKerja: '[1,2,3,4,5]',
      maxFollowups: 4,
    });
    assert.equal(res.statusCode, 200, res.body);
    const row = await getPrisma().user.findUnique({ where: { phone } });
    assert.equal(row?.reminderPagi, '07:10');
    assert.equal(row?.reminderSore, '16:40');
    assert.deepEqual(row?.hariKerja, [1, 2, 3, 4, 5]);
    assert.equal(row?.maxFollowups, 4);
  });

  test('POST /users/bulk -> 413 csv_too_large', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: 'x'.repeat(65537) },
    });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error, 'csv_too_large');
  });

  test('POST /users/bulk success user_bulk_upsert audit', async () => {
    const p1 = bulkPhone(1);
    const p2 = bulkPhone(2);
    phones.push(p1, p2);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/users/bulk',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { csv: `phone,name\n${p1},Satu\n${p2},Dua` },
    });
    assert.equal(res.statusCode, 200);
    const summary = res.json().summary as { inserted: number; updated: number; unique: number };
    assert.ok(summary.inserted + summary.updated >= 2);
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { action: 'user_bulk_upsert', actorApiKeyId: keyWriteId },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(audit);
    const meta = audit!.metadata as { unique?: number };
    assert.equal(meta.unique, 2);
  });

  describe('POST /users/bulk-action', () => {
    test('activate and deactivate succeed and write one user_patch audit per affected user', async () => {
      const inactive = await seedUser('Bulk Inactive');
      await getPrisma().user.update({
        where: { phone: inactive },
        data: { isActive: false },
      });
      const active = await seedUser('Bulk Active');

      const activateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [inactive],
      });
      assert.equal(activateRes.statusCode, 200, activateRes.body);
      assert.deepEqual(activateRes.json(), { succeeded: [inactive], skipped: [] });
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: inactive } }))?.isActive,
        true,
      );

      const deactivateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'deactivate',
        phones: [active],
      });
      assert.equal(deactivateRes.statusCode, 200, deactivateRes.body);
      assert.deepEqual(deactivateRes.json(), { succeeded: [active], skipped: [] });
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: active } }))?.isActive,
        false,
      );

      const audits = await getPrisma().adminAuditLog.findMany({
        where: {
          action: 'user_patch',
          actorAdminId: ADMIN_ID,
          targetId: { in: [inactive, active] },
        },
      });
      assert.equal(audits.length, 2);
      for (const row of audits) {
        assert.deepEqual(row.metadata, { bulk: true, action: row.targetId === inactive ? 'activate' : 'deactivate' });
      }
    });

    test('skips not_found, admin, and already_in_state without audit', async () => {
      const missing = uniquePhone();
      const adminPhone = await seedUser('Bulk Admin', 'admin');
      const alreadyActive = await seedUser('Bulk Already Active');
      const alreadyInactive = await seedUser('Bulk Already Inactive');
      await getPrisma().user.update({
        where: { phone: alreadyInactive },
        data: { isActive: false },
      });

      const deactivateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'deactivate',
        phones: [missing, adminPhone, alreadyInactive],
      });
      assert.equal(deactivateRes.statusCode, 200, deactivateRes.body);
      assert.deepEqual(deactivateRes.json(), {
        succeeded: [],
        skipped: [
          { phone: missing, reason: 'not_found' },
          { phone: adminPhone, reason: 'admin' },
          { phone: alreadyInactive, reason: 'already_in_state' },
        ],
      });

      const activateRes = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [alreadyActive],
      });
      assert.equal(activateRes.statusCode, 200, activateRes.body);
      assert.deepEqual(activateRes.json().skipped, [
        { phone: alreadyActive, reason: 'already_in_state' },
      ]);

      const bulkAudits = await getPrisma().adminAuditLog.findMany({
        where: {
          actorAdminId: ADMIN_ID,
          action: 'user_patch',
          targetId: { in: [missing, adminPhone, alreadyInactive, alreadyActive] },
        },
      });
      assert.equal(bulkAudits.length, 0);
      assert.equal(
        (await getPrisma().user.findUnique({ where: { phone: adminPhone } }))?.isActive,
        true,
      );
    });

    test('schema rejects empty list, more than 100 phones, and unknown action', async () => {
      const empty = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: [],
      });
      assert.equal(empty.statusCode, 400);
      assert.equal(empty.json().error, 'validation_error');

      const tooMany = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'activate',
        phones: Array.from({ length: 101 }, (_, i) => uniquePhone() + String(i)),
      });
      assert.equal(tooMany.statusCode, 400);
      assert.equal(tooMany.json().error, 'validation_error');

      const unknown = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'rename',
        phones: [uniquePhone()],
      });
      assert.equal(unknown.statusCode, 400);
      assert.equal(unknown.json().error, 'validation_error');
    });

    test('invite enqueues activation_invite for active Cold user and writes audit', async () => {
      const phone = await seedUser('Bulk Invite Cold');
      const res = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'invite',
        phones: [phone],
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { succeeded: [phone], skipped: [] });

      const jobs = await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized', 'active']);
      const inviteJobs = jobs.filter(
        (job) => job.data.kind === 'activation_invite' && job.data.phone === phone,
      );
      assert.equal(inviteJobs.length, 1);
      assert.equal(inviteJobs[0]!.data.kind, 'activation_invite');
      await Promise.all(inviteJobs.map((job) => job.remove()));

      const audit = await getPrisma().adminAuditLog.findFirst({
        where: { action: 'user_activation_invite', actorAdminId: ADMIN_ID, targetId: phone },
      });
      assert.ok(audit);
      assert.deepEqual(audit!.metadata, { bulk: true, action: 'invite', botId: 'bot_default' });
    });

    test('invite skips inactive and already verified users without enqueue or audit', async () => {
      const inactive = await seedUser('Bulk Invite Inactive');
      await getPrisma().user.update({
        where: { phone: inactive },
        data: { isActive: false },
      });
      const verified = await seedUser('Bulk Invite Verified');
      await getPrisma().user.update({
        where: { phone: verified },
        data: { contactTrust: 'verified', verifiedAt: new Date() },
      });

      const res = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'invite',
        phones: [inactive, verified],
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), {
        succeeded: [],
        skipped: [
          { phone: inactive, reason: 'user_inactive' },
          { phone: verified, reason: 'already_verified' },
        ],
      });

      const jobs = await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized', 'active']);
      assert.equal(
        jobs.filter(
          (job) =>
            job.data.kind === 'activation_invite' &&
            (job.data.phone === inactive || job.data.phone === verified),
        ).length,
        0,
      );

      const audits = await getPrisma().adminAuditLog.findMany({
        where: {
          actorAdminId: ADMIN_ID,
          action: 'user_activation_invite',
          targetId: { in: [inactive, verified] },
        },
      });
      assert.equal(audits.length, 0);
    });

    test('delete removes plain users and skips Menara-linked and admin', async () => {
      const plain = await seedUser('Bulk Delete Plain');
      const adminPhone = await seedUser('Bulk Delete Admin', 'admin');
      const menaraPhone = uniquePhone();
      phones.push(menaraPhone);
      const pegId = `bulk76-${menaraPhone}`;
      menaraIds.push(pegId);
      await getPrisma().menaraPegawai.create({
        data: {
          id: pegId,
          nip: `nip-${menaraPhone}`,
          namaLengkap: 'Bulk Delete Menara',
          status: 'AKTIF',
          nomorHp: menaraPhone,
        },
      });
      await getPrisma().user.create({
        data: {
          phone: menaraPhone,
          name: 'Bulk Delete Menara',
          role: 'user',
          isActive: true,
          contactTrust: 'cold',
          menaraPegawaiId: pegId,
        },
      });

      const res = await adminWrite('POST', '/api/v1/users/bulk-action', {
        action: 'delete',
        phones: [plain, menaraPhone, adminPhone],
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), {
        succeeded: [plain],
        skipped: [
          { phone: menaraPhone, reason: 'menara_linked' },
          { phone: adminPhone, reason: 'admin' },
        ],
      });

      assert.equal(await getPrisma().user.findUnique({ where: { phone: plain } }), null);
      assert.ok(await getPrisma().user.findUnique({ where: { phone: menaraPhone } }));
      assert.ok(await getPrisma().user.findUnique({ where: { phone: adminPhone } }));

      const audits = await getPrisma().adminAuditLog.findMany({
        where: { action: 'user_delete', actorAdminId: ADMIN_ID, targetId: { in: [plain, menaraPhone, adminPhone] } },
      });
      assert.equal(audits.length, 1);
      assert.equal(audits[0]!.targetId, plain);
      assert.deepEqual(audits[0]!.metadata, { bulk: true, action: 'delete' });
    });

    test('API key gets 403', async () => {
      const phone = await seedUser();
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/users/bulk-action',
        headers: { 'x-api-key': KEY_WRITE },
        payload: { action: 'activate', phones: [phone] },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().error, 'forbidden');
    });

    test('admin cookie session requires CSRF', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/users/bulk-action',
        cookies: adminCookies(),
        payload: { action: 'activate', phones: [uniquePhone()] },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().error, 'csrf_required');
    });
  });

  async function seedMenaraUser(opts: {
    name: string;
    isActive: boolean;
    contactTrust: 'cold' | 'verified';
    linked: boolean;
  }): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    let pegId: string | null = null;
    if (opts.linked) {
      pegId = `pend77-${phone}`;
      menaraIds.push(pegId);
      await getPrisma().menaraPegawai.create({
        data: {
          id: pegId,
          nip: `nip-${phone}`,
          namaLengkap: opts.name,
          status: 'AKTIF',
          nomorHp: phone,
        },
      });
    }
    await getPrisma().user.create({
      data: {
        phone,
        name: opts.name,
        role: 'user',
        isActive: opts.isActive,
        contactTrust: opts.contactTrust,
        verifiedAt: opts.contactTrust === 'verified' ? new Date() : null,
        menaraPegawaiId: pegId,
      },
    });
    return phone;
  }

  test('GET /users?menara=linked&active=true&trust=cold returns only matching users', async () => {
    const tag = `Pend77 ${RUN}`;
    const matchA = await seedMenaraUser({
      name: `${tag} linked-active-cold-a`,
      isActive: true,
      contactTrust: 'cold',
      linked: true,
    });
    const matchB = await seedMenaraUser({
      name: `${tag} linked-active-cold-b`,
      isActive: true,
      contactTrust: 'cold',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} linked-active-verified`,
      isActive: true,
      contactTrust: 'verified',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} linked-inactive-cold`,
      isActive: false,
      contactTrust: 'cold',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} unlinked-active-cold`,
      isActive: true,
      contactTrust: 'cold',
      linked: false,
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/users?menara=linked&active=true&trust=cold&q=${encodeURIComponent(tag)}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200, res.body);
    const users = res.json().users as Array<{ phone: string }>;
    assert.deepEqual(
      users.map((u) => u.phone).sort(),
      [matchA, matchB].sort(),
    );

    const ignored = await app.inject({
      method: 'GET',
      url: `/api/v1/users?menara=all&active=false&trust=nope&q=${encodeURIComponent(tag)}`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(ignored.statusCode, 200);
    assert.equal((ignored.json().users as unknown[]).length, 5);
  });

  test('GET /users/menara-pending-invite-count counts linked active non-verified users', async () => {
    const before = await app.inject({
      method: 'GET',
      url: '/api/v1/users/menara-pending-invite-count',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(before.statusCode, 200, before.body);
    const beforeCount = before.json().count as number;
    assert.equal(typeof beforeCount, 'number');

    const tag = `Pend77c ${RUN}`;
    await seedMenaraUser({
      name: `${tag} linked-active-cold`,
      isActive: true,
      contactTrust: 'cold',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} linked-active-cold-2`,
      isActive: true,
      contactTrust: 'cold',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} linked-active-verified`,
      isActive: true,
      contactTrust: 'verified',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} linked-inactive-cold`,
      isActive: false,
      contactTrust: 'cold',
      linked: true,
    });
    await seedMenaraUser({
      name: `${tag} unlinked-active-cold`,
      isActive: true,
      contactTrust: 'cold',
      linked: false,
    });

    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/users/menara-pending-invite-count',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(after.statusCode, 200, after.body);
    assert.deepEqual(Object.keys(after.json()).sort(), ['count']);
    assert.equal(after.json().count, beforeCount + 2);
  });
});