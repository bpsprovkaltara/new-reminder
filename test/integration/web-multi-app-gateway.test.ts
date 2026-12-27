import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';

vi.mock('node:dns/promises', { spy: true });

import { buildWebApp, type WebApp } from './support/web-app';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';
import { env } from '../../src/config/env';
import {
  closeNotificationQueue,
  getNotificationQueue,
} from '../../src/queues/notification-queue';
import { _resetOnDemandSyncCooldown } from '../../src/services/recipient-resolver.service';

const RUN = Date.now();
const ADMIN_EMAIL = `multi-app-gw-${RUN}@test.local`;
const CSRF = `csrf-multi-app-${RUN}`;

const USER_1_PHONE = `62815${String(RUN).slice(-8)}`;
const USER_2_PHONE = `62816${String(RUN).slice(-8)}`;
const USER_SYNCED_PHONE = `62817${String(RUN).slice(-8)}`;
const PEG_1_ID = `peg-gw-1-${RUN}`;
const PEG_1_NIP = `19900101${String(RUN).slice(-10)}`;
const PEG_NOPHONE_ID = `peg-gw-nophone-${RUN}`;
const PEG_NOPHONE_NIP = `19900202${String(RUN).slice(-10)}`;
const PEG_SYNCED_ID = `peg-gw-synced-${RUN}`;
const PEG_SYNCED_NIP = `19900303${String(RUN).slice(-10)}`;

const createdKeyIds: string[] = [];
const createdNotificationIds: string[] = [];
let adminId: string;

describe('Multi-app ApiKey profiles & gateway intake (integration)', () => {
  let app: WebApp;

  beforeAll(async () => {
    app = await buildWebApp();
    const prisma = getPrisma();
    const hash = await bunPasswordHasher.hash(`MultiApp-${RUN}`);
    const admin = await prisma.adminUser.create({
      data: { email: ADMIN_EMAIL, passwordHash: hash },
    });
    adminId = admin.id;

    await prisma.menaraPegawai.createMany({
      data: [
        {
          id: PEG_1_ID,
          nip: PEG_1_NIP,
          namaLengkap: 'Pegawai Menara Satu',
          status: 'AKTIF',
          deleted: false,
          nomorHp: USER_1_PHONE,
        },
        {
          id: PEG_NOPHONE_ID,
          nip: PEG_NOPHONE_NIP,
          namaLengkap: 'Pegawai Tanpa HP',
          status: 'AKTIF',
          deleted: false,
          nomorHp: null,
        },
      ],
    });
    await prisma.user.createMany({
      data: [
        {
          phone: USER_1_PHONE,
          name: 'Pegawai Menara Satu',
          role: 'user',
          isActive: true,
          contactTrust: 'verified',
          menaraPegawaiId: PEG_1_ID,
        },
        {
          phone: USER_2_PHONE,
          name: 'Pegawai Dua',
          role: 'user',
          isActive: true,
          contactTrust: 'cold',
        },
      ],
    });
  });

  afterEach(async () => {
    vi.mocked(lookup).mockReset();
    vi.restoreAllMocks();
    await _resetOnDemandSyncCooldown();
    const prisma = getPrisma();
    if (createdNotificationIds.length) {
      await prisma.adminAuditLog.deleteMany({
        where: { targetId: { in: createdNotificationIds } },
      });
      await prisma.notification.deleteMany({
        where: { id: { in: createdNotificationIds.splice(0) } },
      });
    }
    if (createdKeyIds.length) {
      await prisma.adminAuditLog.deleteMany({
        where: { targetId: { in: createdKeyIds } },
      });
      await prisma.apiKey.deleteMany({
        where: { id: { in: createdKeyIds.splice(0) } },
      });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.notification.deleteMany({
      where: { phone: { in: [USER_1_PHONE, USER_2_PHONE, USER_SYNCED_PHONE] } },
    });
    await prisma.user.deleteMany({
      where: { phone: { in: [USER_1_PHONE, USER_2_PHONE, USER_SYNCED_PHONE] } },
    });
    await prisma.menaraPegawai.deleteMany({
      where: { id: { in: [PEG_1_ID, PEG_NOPHONE_ID, PEG_SYNCED_ID] } },
    });
    await prisma.setting.deleteMany({ where: { key: 'menara_sync_cursor' } });
    await prisma.adminRefreshToken.deleteMany({ where: { adminUserId: adminId } });
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: adminId } });
    await prisma.adminUser.delete({ where: { id: adminId } });
    await closeNotificationQueue();
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(adminId, ADMIN_EMAIL),
      [COOKIE_CSRF]: CSRF,
    };
  }

  async function createAppKey(payload: Record<string, unknown>) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      id: string;
      key: string;
      appCode: string | null;
      appLabel: string | null;
      defaultCallbackUrl: string | null;
      webhookSecret?: string;
      hasWebhookSecret: boolean;
    };
    createdKeyIds.push(body.id);
    return body;
  }

  test('POST /api-keys creates app profile with encrypted webhookSecret revealed once, never returned on GET', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    const body = await createAppKey({
      name: 'Menara Prod',
      scopes: ['read', 'write'],
      appCode: 'menara',
      appLabel: 'MENARA',
      defaultCallbackUrl: 'https://menara.example.com/webhooks/wa',
    });

    assert.equal(body.appCode, 'menara');
    assert.equal(body.appLabel, 'MENARA');
    assert.equal(body.defaultCallbackUrl, 'https://menara.example.com/webhooks/wa');
    assert.match(body.webhookSecret ?? '', /^whsec_/);
    assert.equal(body.hasWebhookSecret, true);

    const dbRow = await getPrisma().apiKey.findUnique({ where: { id: body.id } });
    assert.ok(dbRow?.webhookSecretEnc);
    assert.ok(!dbRow.webhookSecretEnc.includes(body.webhookSecret!));

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
    });
    assert.equal(list.statusCode, 200);
    const found = (list.json().keys as Array<Record<string, unknown>>).find(
      (k) => k.id === body.id,
    );
    assert.ok(found);
    assert.equal(found.appCode, 'menara');
    assert.equal(found.appLabel, 'MENARA');
    assert.equal(found.defaultCallbackUrl, 'https://menara.example.com/webhooks/wa');
    assert.equal(found.hasWebhookSecret, true);
    assert.equal('webhookSecret' in found, false);
    assert.equal('webhookSecretEnc' in found, false);
  });

  test('POST /api-keys rejects unsafe SSRF defaultCallbackUrl', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: {
        name: 'Bad SSRF App',
        appCode: 'badapp',
        defaultCallbackUrl: 'http://127.0.0.1:9000/hook',
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unsafe_callback_url');
  });

  test('PATCH /api-keys/:id updates app profile fields and POST rotate-webhook-secret rotates secret', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    const created = await createAppKey({
      name: 'Kinara Staging',
      scopes: ['read', 'write'],
      appCode: 'kinara',
    });
    assert.equal(created.appLabel, 'KINARA');

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/api-keys/${created.id}`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: {
        name: 'Kinara Prod',
        appLabel: 'KINARA BPS',
        defaultCallbackUrl: 'https://kinara.example.com/cb',
      },
    });
    assert.equal(patch.statusCode, 200, patch.body);
    assert.equal(patch.json().key.name, 'Kinara Prod');
    assert.equal(patch.json().key.appLabel, 'KINARA BPS');
    assert.equal(patch.json().key.defaultCallbackUrl, 'https://kinara.example.com/cb');
    assert.equal(patch.json().key.hasWebhookSecret, true);
    assert.ok(!/whsec_|webhookSecretEnc|keyHash/.test(patch.body), patch.body);
    assert.ok(await getPrisma().adminAuditLog.findFirst({ where: { targetId: created.id, action: 'api_key_update' } }));

    const rotate = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${created.id}/rotate-webhook-secret`,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
    });
    assert.equal(rotate.statusCode, 200, rotate.body);
    const rotBody = rotate.json() as { ok: boolean; webhookSecret: string };
    assert.equal(rotBody.ok, true);
    assert.match(rotBody.webhookSecret, /^whsec_/);
    assert.notEqual(rotBody.webhookSecret, created.webhookSecret);

    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: created.id, action: 'api_key_rotate_webhook_secret' },
    });
    assert.ok(audit);
  });

  test('PATCH /api/v1/settings persists gateway SLA/maxLength/webhookMaxAttempts and trustGate.coldContactFooter', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: {
        settings: {
          'gateway.notificationSlaMinutes': 25,
          'gateway.maxMessageLength': 2000,
          'gateway.webhookMaxAttempts': 7,
          'trustGate.coldContactFooter': 'Balas pesan ini sekali untuk aktivasi.',
        },
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { settings: Record<string, unknown> };
    assert.equal(body.settings['gateway.notificationSlaMinutes'], 25);
    assert.equal(body.settings['gateway.maxMessageLength'], 2000);
    assert.equal(body.settings['gateway.webhookMaxAttempts'], 7);
    assert.equal(
      body.settings['trustGate.coldContactFooter'],
      'Balas pesan ini sekali untuk aktivasi.',
    );

    await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload: {
        settings: {
          'gateway.notificationSlaMinutes': 15,
          'gateway.maxMessageLength': 4096,
          'gateway.webhookMaxAttempts': 5,
          'trustGate.coldContactFooter':
            'Simpan nomor ini dan balas pesan ini sekali agar pengingat & layanan WhatsApp aktif penuh.',
        },
      },
    });
  });

  test('POST /notifications supports menaraPegawaiId, nip, phone, topic formatting, and defaultCallbackUrl', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    const menaraKey = await createAppKey({
      name: 'Menara Gateway',
      scopes: ['read', 'write'],
      appCode: 'menara',
      appLabel: 'MENARA',
      defaultCallbackUrl: 'https://menara.example.com/hooks/wa',
    });

    // Lookup by menaraPegawaiId with topic
    const byId = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${menaraKey.key}` },
      payload: {
        recipient: { menaraPegawaiId: PEG_1_ID },
        message: 'Tiket KONS-2026-001 telah dijawab.',
        topic: 'Konsultasi SDM',
        priority: 'urgent',
        idempotencyKey: `menara:konsultasi:001:replied-${RUN}`,
      },
    });
    assert.equal(byId.statusCode, 200, byId.body);
    const n1 = byId.json().notification as {
      id: string;
      phone: string;
      message: string;
      topic: string | null;
      callbackUrl: string | null;
    };
    createdNotificationIds.push(n1.id);
    assert.equal(n1.phone, USER_1_PHONE);
    assert.equal(n1.topic, 'Konsultasi SDM');
    assert.equal(
      n1.message,
      '*[MENARA · Konsultasi SDM]*\nTiket KONS-2026-001 telah dijawab.',
    );
    assert.equal(n1.callbackUrl, 'https://menara.example.com/hooks/wa');

    // Lookup by nip without topic -> *[MENARA]* header + callbackUrl override
    const byNip = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': menaraKey.key },
      payload: {
        recipient: { nip: PEG_1_NIP },
        message: 'Status tiket diperbarui.',
        callbackUrl: 'https://override.example.com/cb',
        idempotencyKey: `menara:konsultasi:002:updated-${RUN}`,
      },
    });
    assert.equal(byNip.statusCode, 200, byNip.body);
    const n2 = byNip.json().notification as {
      id: string;
      phone: string;
      message: string;
      callbackUrl: string | null;
    };
    createdNotificationIds.push(n2.id);
    assert.equal(n2.phone, USER_1_PHONE);
    assert.equal(n2.message, '*[MENARA]*\nStatus tiket diperbarui.');
    assert.equal(n2.callbackUrl, 'https://override.example.com/cb');

    // Employee in Menara roster without valid phone -> 400 recipient_missing_phone
    const missingPhone = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': menaraKey.key },
      payload: {
        recipient: { menaraPegawaiId: PEG_NOPHONE_ID },
        message: 'Halo',
      },
    });
    assert.equal(missingPhone.statusCode, 400);
    assert.equal(missingPhone.json().error, 'recipient_missing_phone');

    // External phone number -> 400 unknown_user
    const external = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': menaraKey.key },
      payload: {
        recipient: { phone: '081999999999' },
        message: 'Halo luar',
      },
    });
    assert.equal(external.statusCode, 400);
    assert.equal(external.json().error, 'unknown_user');
  });

  test('On-demand Menara incremental sync resolves local cache miss once and respects 30s cooldown', async () => {
    const mutableEnv = env as { MENARA_BASE_URL: string; MENARA_API_KEY: string };
    const prevBase = mutableEnv.MENARA_BASE_URL;
    const prevKey = mutableEnv.MENARA_API_KEY;
    mutableEnv.MENARA_BASE_URL = 'https://menara-sync.test';
    mutableEnv.MENARA_API_KEY = 'menara-test-secret';

    const prisma = getPrisma();
    await prisma.setting.upsert({
      where: { key: 'menara_sync_cursor' },
      create: { key: 'menara_sync_cursor', value: '100' },
      update: { value: '100' },
    });

    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          success: true,
          nextCursor: '101',
          hasMore: false,
          data: [
            {
              cursor: '101',
              action: 'UPSERT',
              pegawai: {
                id: PEG_SYNCED_ID,
                nip: PEG_SYNCED_NIP,
                namaLengkap: 'Pegawai Baru Sync',
                status: 'AKTIF',
                deleted: false,
                nomorHp: USER_SYNCED_PHONE,
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const kinaraKey = await createAppKey({
        name: 'Kinara Sync Test',
        scopes: ['read', 'write'],
        appCode: 'kinara',
        appLabel: 'KINARA',
      });

      // Local miss -> triggers on-demand incremental sync -> succeeds!
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/notifications',
        headers: { 'x-api-key': kinaraKey.key },
        payload: {
          recipient: { nip: PEG_SYNCED_NIP },
          message: 'Penugasan baru tersedia.',
          topic: 'Penugasan',
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      const created = res.json().notification as { id: string; phone: string };
      createdNotificationIds.push(created.id);
      assert.equal(created.phone, USER_SYNCED_PHONE);
      assert.equal(fetchCalls, 1);

      // Second miss within 30s cooldown -> does NOT call Menara again
      const miss = await app.inject({
        method: 'POST',
        url: '/api/v1/notifications',
        headers: { 'x-api-key': kinaraKey.key },
        payload: {
          recipient: { nip: '999999999999999999' },
          message: 'Tidak ada',
        },
      });
      assert.equal(miss.statusCode, 400);
      assert.equal(miss.json().error, 'unknown_user');
      assert.equal(fetchCalls, 1);
    } finally {
      globalThis.fetch = origFetch;
      mutableEnv.MENARA_BASE_URL = prevBase;
      mutableEnv.MENARA_API_KEY = prevKey;
    }
  });

  test('POST /notifications/batch enforces mandatory idempotencyKey, isolates per-app keys, and enqueues wave jobs', async () => {
    const kinaraKey = await createAppKey({
      name: 'Kinara Batch',
      scopes: ['read', 'write'],
      appCode: 'kinara',
      appLabel: 'KINARA',
    });
    const menaraKey = await createAppKey({
      name: 'Menara Isolation',
      scopes: ['read', 'write'],
      appCode: 'menara',
      appLabel: 'MENARA',
    });

    const sharedIdem = `kinara:task:42:assigned-${RUN}`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/batch',
      headers: { 'x-api-key': kinaraKey.key },
      payload: {
        topic: 'Penugasan Baru',
        items: [
          {
            recipient: { menaraPegawaiId: PEG_1_ID },
            message: 'Anda ditugaskan pada kegiatan A.',
            idempotencyKey: sharedIdem,
          },
          {
            recipient: { phone: USER_2_PHONE },
            message: 'Anda ditugaskan pada kegiatan B.',
            idempotencyKey: `kinara:task:43:assigned-${RUN}`,
          },
          {
            recipient: { phone: USER_2_PHONE },
            message: 'Tanpa idempotencyKey harus ditolak',
          },
          {
            recipient: { menaraPegawaiId: PEG_NOPHONE_ID },
            message: 'Tanpa nomor HP',
            idempotencyKey: `kinara:task:44:assigned-${RUN}`,
          },
        ],
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      ok: boolean;
      summary: { total: number; queued: number; deduplicated: number; failed: number };
      results: Array<{
        index: number;
        ok: boolean;
        deduplicated?: boolean;
        error?: string;
        notification?: { id: string; message: string };
      }>;
    };
    assert.equal(body.ok, true);
    assert.deepEqual(body.summary, { total: 4, queued: 2, deduplicated: 0, failed: 2 });
    assert.equal(body.results[0].ok, true);
    assert.equal(
      body.results[0].notification?.message,
      '*[KINARA · Penugasan Baru]*\nAnda ditugaskan pada kegiatan A.',
    );
    assert.equal(body.results[2].ok, false);
    assert.equal(body.results[2].error, 'idempotency_key_required');
    assert.equal(body.results[3].ok, false);
    assert.equal(body.results[3].error, 'recipient_missing_phone');

    const id0 = body.results[0].notification!.id;
    const id1 = body.results[1].notification!.id;
    createdNotificationIds.push(id0, id1);

    // Verify BullMQ wave-pooled jobs exist with priority: 'normal'
    const q = getNotificationQueue();
    const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
    const job0 = jobs.find((j) => j.data.notificationId === id0);
    assert.ok(job0, 'batch item 0 must be enqueued');
    assert.equal(job0.data.priority, 'normal');

    // Same idempotencyKey under a different app profile (Menara) does NOT deduplicate Kinara's notification
    const otherApp = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { 'x-api-key': menaraKey.key },
      payload: {
        recipient: { phone: USER_1_PHONE },
        message: 'Isolated app',
        idempotencyKey: sharedIdem,
      },
    });
    assert.equal(otherApp.statusCode, 200);
    assert.equal(otherApp.json().deduplicated, undefined);
    assert.notEqual(otherApp.json().notification.id, id0);
    createdNotificationIds.push(otherApp.json().notification.id);
  });
});
