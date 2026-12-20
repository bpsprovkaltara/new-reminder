import { describe, test, beforeAll, afterAll, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';

vi.mock('node:dns/promises', { spy: true });

vi.hoisted(() => {
  process.env.THROTTLE_PROFILE = 'trusted';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
});

import type { Job } from 'bullmq';
import * as db from '../../src/db/database';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { env } from '../../src/config/env';
import {
  _test as queueTest,
  closeNotificationQueue,
  type NotificationJobPayload,
  type NotificationWebhookJobPayload,
} from '../../src/queues/notification-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import {
  blockReachOut,
  clearReachOut,
} from '../../src/infra/reachout-suppression';
import { signNotificationWebhookBody } from '../../src/services/notification-webhook.service';
import {
  encryptWebhookSecret,
  generateWebhookSecret,
} from '../../src/services/webhook-secret-crypto';
import { hashApiKey } from '../../src/repositories/api-key.repository';

const RUN = Date.now();
const COLD_PHONE = `62818${String(RUN).slice(-8)}`;
const VERIFIED_PHONE = `62819${String(RUN).slice(-8)}`;

describe('Multi-app gateway worker & webhook signing (integration)', () => {
  const createdKeyIds: string[] = [];
  const createdNotifIds: string[] = [];

  beforeAll(async () => {
    await db.connect();
    const prisma = getPrisma();
    await prisma.user.createMany({
      data: [
        {
          phone: COLD_PHONE,
          name: 'Cold Employee',
          role: 'user',
          isActive: true,
          contactTrust: 'cold',
        },
        {
          phone: VERIFIED_PHONE,
          name: 'Verified Employee',
          role: 'user',
          isActive: true,
          contactTrust: 'verified',
          verifiedAt: new Date(),
        },
      ],
    });
    waTest.setIsReady(true);
  });

  afterEach(async () => {
    vi.mocked(lookup).mockReset();
    waTest.setSendMessageOverride(null);
    await clearReachOut(COLD_PHONE);
    const prisma = getPrisma();
    if (createdNotifIds.length) {
      await prisma.notification.deleteMany({
        where: { id: { in: createdNotifIds.splice(0) } },
      });
    }
    if (createdKeyIds.length) {
      await prisma.apiKey.deleteMany({
        where: { id: { in: createdKeyIds.splice(0) } },
      });
    }
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.user.deleteMany({
      where: { phone: { in: [COLD_PHONE, VERIFIED_PHONE] } },
    });
    await closeNotificationQueue();
    await closeRedis();
    await db.close();
  });

  test('Cold contact receives transactional notification with onboarding footer; Verified contact gets message without footer', async () => {
    const sentMessages: Array<{ phone: string; text: string }> = [];
    waTest.setSendMessageOverride(async (phone: string, text: string) => {
      sentMessages.push({ phone, text });
      return { key: { id: `wa-${sentMessages.length}` } };
    });

    const coldRow = await db.createNotificationQueued({
      phone: COLD_PHONE,
      message: '*[MENARA · Konsultasi SDM]*\nTiket KONS-01 dijawab.',
    });
    const verifiedRow = await db.createNotificationQueued({
      phone: VERIFIED_PHONE,
      message: '*[MENARA · Konsultasi SDM]*\nTiket KONS-02 dijawab.',
    });
    createdNotifIds.push(coldRow.id, verifiedRow.id);

    await queueTest.processNotificationJob({
      id: 'cold-job-1',
      data: {
        notificationId: coldRow.id,
        phone: COLD_PHONE,
        message: '*[MENARA · Konsultasi SDM]*\nTiket KONS-01 dijawab.',
        expiresAtMs: Date.now() + 600_000,
      },
    } as unknown as Job<NotificationJobPayload>);

    await queueTest.processNotificationJob({
      id: 'verified-job-1',
      data: {
        notificationId: verifiedRow.id,
        phone: VERIFIED_PHONE,
        message: '*[MENARA · Konsultasi SDM]*\nTiket KONS-02 dijawab.',
        expiresAtMs: Date.now() + 600_000,
      },
    } as unknown as Job<NotificationJobPayload>);

    assert.equal(sentMessages.length, 2);
    assert.ok(sentMessages[0].text.includes('Tiket KONS-01 dijawab.'));
    assert.ok(
      sentMessages[0].text.includes('Simpan nomor ini'),
      `expected cold contact footer, got: ${sentMessages[0].text}`,
    );
    assert.equal(
      sentMessages[1].text,
      '*[MENARA · Konsultasi SDM]*\nTiket KONS-02 dijawab.',
    );
  });

  test('Cold contact under active ack-463 reach-out block is skipped and marked FAILED', async () => {
    let sendCalls = 0;
    waTest.setSendMessageOverride(async () => {
      sendCalls += 1;
      return { key: { id: 'should-not-send' } };
    });

    await blockReachOut(COLD_PHONE, 60_000);
    const row = await db.createNotificationQueued({
      phone: COLD_PHONE,
      message: 'Blocked cold notif',
    });
    createdNotifIds.push(row.id);

    await queueTest.processNotificationJob({
      id: 'cold-463-job',
      data: {
        notificationId: row.id,
        phone: COLD_PHONE,
        message: 'Blocked cold notif',
        expiresAtMs: Date.now() + 600_000,
      },
    } as unknown as Job<NotificationJobPayload>);

    assert.equal(sendCalls, 0);
    const updated = await db.getNotification(row.id);
    assert.equal(updated?.status, 'FAILED');
    assert.equal(updated?.lastError, 'reachout_restricted');
  });

  test('Webhook signs with owning ApiKey per-app webhookSecret and picks up rotated secret', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const prisma = getPrisma();
    const secret1 = generateWebhookSecret();
    const keyRow = await prisma.apiKey.create({
      data: {
        name: 'Menara Webhook App',
        keyPrefix: `nrk_wh_${String(RUN).slice(-5)}`,
        keyHash: hashApiKey(`nrk_wh_${RUN}_full_secret_value`),
        scopes: ['read', 'write'],
        appCode: 'menara',
        appLabel: 'MENARA',
        webhookSecretEnc: encryptWebhookSecret(secret1),
        webhookSecretUpdatedAt: new Date(),
      },
    });
    createdKeyIds.push(keyRow.id);

    const notif = await db.createNotificationQueued({
      phone: VERIFIED_PHONE,
      message: 'Webhook per-app signing',
      callbackUrl: 'https://menara.example.com/webhooks/wa',
      createdByApiKeyId: keyRow.id,
    });
    createdNotifIds.push(notif.id);

    const captured: Array<{ body: string; signature: string; notifId: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      captured.push({
        body: String(init?.body ?? ''),
        signature: headers['X-Signature'],
        notifId: headers['X-Notification-Id'],
      });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    try {
      const makeJob = () =>
        ({
          id: 'wh-per-app',
          attemptsMade: 0,
          data: {
            notificationId: notif.id,
            phone: VERIFIED_PHONE,
            status: 'SENT',
            callbackUrl: 'https://menara.example.com/webhooks/wa',
            sentAtIso: new Date().toISOString(),
          } satisfies NotificationWebhookJobPayload,
        }) as unknown as Job<NotificationWebhookJobPayload>;

      await queueTest.processNotificationWebhookJob(makeJob());
      assert.equal(captured.length, 1);
      assert.equal(captured[0].notifId, notif.id);
      assert.equal(
        captured[0].signature,
        signNotificationWebhookBody(captured[0].body, secret1),
      );

      // Rotate per-app webhook secret and verify new signature
      const secret2 = generateWebhookSecret();
      await db.rotateApiKeyWebhookSecret(
        keyRow.id,
        encryptWebhookSecret(secret2),
        new Date(),
      );

      await queueTest.processNotificationWebhookJob(makeJob());
      assert.equal(captured.length, 2);
      assert.equal(
        captured[1].signature,
        signNotificationWebhookBody(captured[1].body, secret2),
      );
      assert.notEqual(captured[1].signature, captured[0].signature);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('Legacy ApiKey without per-app webhookSecret falls back seamlessly to global NOTIFY_WEBHOOK_SECRET', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
    const prevSecret = mutableEnv.NOTIFY_WEBHOOK_SECRET;
    mutableEnv.NOTIFY_WEBHOOK_SECRET = 'legacy-global-webhook-secret';

    const prisma = getPrisma();
    const legacyKey = await prisma.apiKey.create({
      data: {
        name: 'Legacy Suaraku Key',
        keyPrefix: `nrk_lg_${String(RUN).slice(-5)}`,
        keyHash: hashApiKey(`nrk_lg_${RUN}_full_secret_value`),
        scopes: ['read', 'write'],
      },
    });
    createdKeyIds.push(legacyKey.id);

    const notif = await db.createNotificationQueued({
      phone: VERIFIED_PHONE,
      message: 'Legacy fallback',
      callbackUrl: 'https://suaraku.example.com/hook',
      createdByApiKeyId: legacyKey.id,
    });
    createdNotifIds.push(notif.id);

    let receivedSig = '';
    let receivedBody = '';
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      receivedSig = headers['X-Signature'];
      receivedBody = String(init?.body ?? '');
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    try {
      await queueTest.processNotificationWebhookJob({
        id: 'wh-legacy',
        attemptsMade: 0,
        data: {
          notificationId: notif.id,
          phone: VERIFIED_PHONE,
          status: 'FAILED',
          callbackUrl: 'https://suaraku.example.com/hook',
          error: 'reachout_restricted',
        },
      } as unknown as Job<NotificationWebhookJobPayload>);

      assert.equal(
        receivedSig,
        signNotificationWebhookBody(receivedBody, 'legacy-global-webhook-secret'),
      );
    } finally {
      globalThis.fetch = origFetch;
      mutableEnv.NOTIFY_WEBHOOK_SECRET = prevSecret;
    }
  });

  test('Per-app webhook secret decryption failure rejects the webhook job without falling back to global NOTIFY_WEBHOOK_SECRET', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const mutableEnv = env as { NOTIFY_WEBHOOK_SECRET: string };
    const prevSecret = mutableEnv.NOTIFY_WEBHOOK_SECRET;
    mutableEnv.NOTIFY_WEBHOOK_SECRET = 'global-secret-must-not-be-used';

    const prisma = getPrisma();
    const corruptKey = await prisma.apiKey.create({
      data: {
        name: 'Corrupt Secret App',
        keyPrefix: `nrk_cr_${String(RUN).slice(-5)}`,
        keyHash: hashApiKey(`nrk_cr_${RUN}_full_secret_value`),
        scopes: ['read', 'write'],
        appCode: 'corrupt',
        appLabel: 'CORRUPT',
        webhookSecretEnc: 'v1:invalid-iv:invalid-tag:invalid-ciphertext',
        webhookSecretUpdatedAt: new Date(),
      },
    });
    createdKeyIds.push(corruptKey.id);

    const notif = await db.createNotificationQueued({
      phone: VERIFIED_PHONE,
      message: 'Should fail webhook signing',
      callbackUrl: 'https://corrupt.example.com/hook',
      createdByApiKeyId: corruptKey.id,
    });
    createdNotifIds.push(notif.id);

    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          queueTest.processNotificationWebhookJob({
            id: 'wh-corrupt',
            attemptsMade: 0,
            data: {
              notificationId: notif.id,
              phone: VERIFIED_PHONE,
              status: 'SENT',
              callbackUrl: 'https://corrupt.example.com/hook',
              sentAtIso: new Date().toISOString(),
            },
          } as unknown as Job<NotificationWebhookJobPayload>),
      );
      assert.equal(fetchCalls, 0, 'Webhook must never be sent with global fallback secret on decrypt error');
    } finally {
      globalThis.fetch = origFetch;
      mutableEnv.NOTIFY_WEBHOOK_SECRET = prevSecret;
    }
  });
});
