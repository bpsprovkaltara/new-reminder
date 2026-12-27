import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';

import {
  assertApiError,
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';
import { getPrisma } from '../../src/infra/prisma';
import * as waAuthRepo from '../../src/repositories/wa-auth.repository';
import {
  adoptOriginalWhatsappBot,
  DEFAULT_BOT_ID,
} from '../../src/services/whatsapp-bot.service';
import { wa, _test as waTest } from '../../src/modules/whatsapp';

const CREDS_RAW = JSON.stringify({
  registered: true,
  me: { id: '6281111110117:7@s.whatsapp.net', name: 'BPS Kaltara Bot' },
  noiseKey: { private: 'secret-private-key-material', public: 'public-key' },
});

describe('#117 adopt existing WhatsApp account as first primary bot (integration)', () => {
  let app: WebApp;
  let who: Credentials;

  beforeAll(async () => {
    app = await startWebApp();
    who = await createCredentials(app);
  });

  afterEach(async () => {
    waTest.setSendMessageOverride(null);
    waTest.setIsReady(false);
  });

  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.whatsappAuthState.deleteMany({ where: { sessionId: 'default' } });
    // Restore active default bot for subsequent sequential integration test files.
    await prisma.whatsappBot.upsert({
      where: { sessionId: 'default' },
      create: {
        id: DEFAULT_BOT_ID,
        name: 'Bot Utama',
        sessionId: 'default',
        phone: '6280000000001',
        status: 'active',
        pairedAt: new Date(),
      },
      update: {
        name: 'Bot Utama',
        phone: '6280000000001',
        status: 'active',
        pairedAt: new Date(),
      },
    });
    await prisma.whatsappSenderConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default', primaryBotId: DEFAULT_BOT_ID },
      update: { primaryBotId: DEFAULT_BOT_ID },
    });
    await who?.remove();
    await app.close();
  });

  test('upgrading a populated single-account DB twice keeps one primary bot, unchanged credentials, unique constraints, and send gating', async () => {
    const prisma = getPrisma();
    // Simulate a pre-upgrade single-account session adopting persisted creds into bot_default.
    await prisma.whatsappBot.update({
      where: { id: DEFAULT_BOT_ID },
      data: { name: 'Bot Utama', phone: null, status: 'pending_pairing', pairedAt: null },
    });
    await waAuthRepo.waAuthSet('default', 'creds', CREDS_RAW);

    const first = await adoptOriginalWhatsappBot({ sessionId: 'default' });
    const second = await adoptOriginalWhatsappBot({ sessionId: 'default' });

    assert.equal(first.bot.id, DEFAULT_BOT_ID);
    assert.equal(second.bot.id, first.bot.id);
    assert.equal(second.created, false);
    assert.equal(second.primaryBotId, first.bot.id);
    assert.equal(second.bot.phone, '6281111110117');
    assert.equal(second.bot.status, 'active');

    const defaultBots = await prisma.whatsappBot.findMany({ where: { sessionId: 'default' } });
    assert.equal(defaultBots.length, 1);

    // Credentials remain byte-for-byte intact.
    assert.equal(await waAuthRepo.waAuthGet('default', 'creds'), CREDS_RAW);

    // Also verify fresh session creation + idempotency on repeat adoption.
    const freshSessionId = `adopt-fresh-${Date.now()}`;
    await waAuthRepo.waAuthSet(
      freshSessionId,
      'creds',
      JSON.stringify({ registered: true, me: { id: '6281111110999:1@s.whatsapp.net' } }),
    );
    const createdFirst = await adoptOriginalWhatsappBot({ sessionId: freshSessionId });
    const createdSecond = await adoptOriginalWhatsappBot({ sessionId: freshSessionId });
    assert.equal(createdFirst.created, true);
    assert.equal(createdSecond.created, false);
    assert.equal(createdSecond.bot.id, createdFirst.bot.id);
    // Existing primary selection is never overwritten by a secondary adoption call.
    assert.equal(createdSecond.primaryBotId, DEFAULT_BOT_ID);
    await prisma.whatsappBot.delete({ where: { id: createdFirst.bot.id } });
    await prisma.whatsappAuthState.deleteMany({ where: { sessionId: freshSessionId } });

    // Unique constraints on session_id and phone are enforced by PostgreSQL.
    await assert.rejects(
      () =>
        prisma.whatsappBot.create({
          data: { name: 'Dup Session', sessionId: 'default', phone: '6281111119999', status: 'active' },
        }),
      /Unique constraint|P2002/,
    );
    await assert.rejects(
      () =>
        prisma.whatsappBot.create({
          data: { name: 'Dup Phone', sessionId: 'other-session', phone: '6281111110117', status: 'active' },
        }),
      /Unique constraint|P2002/,
    );

    // A pending pairing cannot send, while the active original bot can send through the transport double.
    const pendingBot = await prisma.whatsappBot.create({
      data: { name: 'Pending Bot', sessionId: 'pending-only', phone: null, status: 'pending_pairing' },
    });
    const sent: Array<{ botId?: string; phone: string; text: unknown }> = [];
    waTest.setSendMessageOverride(async (phone, content, options) => {
      sent.push({ botId: options.botId, phone, text: content });
      return { key: { id: 'sim-msg-1' } };
    });

    try {
      const blocked = await wa.sendMessage('6281234500001', 'must not send', { botId: pendingBot.id });
      assert.equal(blocked, null);
      assert.equal(sent.length, 0);

      const allowed = await wa.sendMessage('6281234500001', 'hello from primary', { botId: first.bot.id });
      assert.ok(allowed);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]?.botId, first.bot.id);
      assert.equal(sent[0]?.phone, '6281234500001');
    } finally {
      await prisma.whatsappBot.delete({ where: { id: pendingBot.id } });
    }
  });

  test('Start REST routes enforce auth before body parsing, CSRF, JSON 404 for unsupported methods, separate states, renaming and redacted audits', async () => {
    const prisma = getPrisma();
    waTest.setIsReady(false);

    // Auth runs BEFORE body parsing: malformed JSON with no auth -> 401; with API key -> 403 (not 400).
    const unauthMalformed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      headers: { 'content-type': 'application/json' },
      payload: '{bad-json',
    });
    assertApiError(unauthMalformed, 401, 'unauthorized');

    const apiKeyMalformed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      headers: { ...who.key.all, 'content-type': 'application/json' },
      payload: '{bad-json',
    });
    assertApiError(apiKeyMalformed, 403, 'forbidden');

    // Unsupported methods return JSON 404 (additional accounts unavailable via POST in #117).
    const postBots = await app.inject({
      method: 'POST',
      url: '/api/v1/wa/bots',
      ...who.admin.write,
      payload: { name: 'Second Bot' },
    });
    assertApiError(postBots, 404, 'not_found');

    const deleteBot = await app.inject({
      method: 'DELETE',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      ...who.admin.write,
    });
    assertApiError(deleteBot, 404, 'not_found');

    // GET /api/v1/wa/bots shows enabled/adminState separate from connectionState and exposes no credentials.
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/wa/bots',
      cookies: who.admin.cookies,
    });
    assert.equal(listRes.statusCode, 200, listRes.body);
    assert.equal(listRes.headers['cache-control'], 'no-store');
    assert.ok(!listRes.body.includes('secret-private-key-material'));
    const listBody = listRes.json() as {
      primaryBotId: string;
      bots: Array<{
        id: string;
        name: string;
        phone: string | null;
        enabled: boolean;
        adminState: string;
        isPrimary: boolean;
        connectionState: string;
        isReady: boolean;
      }>;
    };
    assert.equal(listBody.primaryBotId, DEFAULT_BOT_ID);
    assert.equal(listBody.bots.length, 1);
    assert.equal(listBody.bots[0]?.enabled, true);
    assert.equal(listBody.bots[0]?.adminState, 'active');
    assert.equal(listBody.bots[0]?.isPrimary, true);
    assert.equal(listBody.bots[0]?.isReady, false);
    assert.notEqual(listBody.bots[0]?.connectionState, 'ready');

    // PATCH /api/v1/wa/bots/:id renames while preserving identity and writes a redacted audit entry.
    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wa/bots/${DEFAULT_BOT_ID}`,
      ...who.admin.write,
      payload: { name: 'Bot Kehadiran BPS' },
    });
    assert.equal(renameRes.statusCode, 200, renameRes.body);
    assert.equal(renameRes.headers['cache-control'], 'no-store');
    const renamed = renameRes.json() as {
      bot: { id: string; name: string; phone: string | null; isPrimary: boolean; enabled: boolean };
    };
    assert.equal(renamed.bot.id, DEFAULT_BOT_ID);
    assert.equal(renamed.bot.name, 'Bot Kehadiran BPS');
    assert.equal(renamed.bot.phone, '6281111110117');
    assert.equal(renamed.bot.isPrimary, true);
    assert.equal(renamed.bot.enabled, true);

    // Re-running adoption preserves the admin-chosen name.
    const afterRenameAdopt = await adoptOriginalWhatsappBot({ sessionId: 'default' });
    assert.equal(afterRenameAdopt.bot.name, 'Bot Kehadiran BPS');

    // Redacted audit row exists and contains no credentials.
    const audit = await prisma.adminAuditLog.findFirst({
      where: { actorAdminId: who.admin.id, action: 'whatsapp_bot_rename', targetId: DEFAULT_BOT_ID },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(audit);
    assert.deepEqual(audit.metadata, { previousName: 'Bot Utama', name: 'Bot Kehadiran BPS' });

    // Legacy status, QR, and public health remain intact and never leak pairing data to API keys or public.
    const legacyStatus = await app.inject({ method: 'GET', url: '/api/v1/wa/status', cookies: who.admin.cookies });
    assert.equal(legacyStatus.statusCode, 200);
    const legacyQr = await app.inject({ method: 'GET', url: '/api/v1/wa/qr', cookies: who.admin.cookies });
    assert.equal(legacyQr.statusCode, 200);
    const apiKeyQr = await app.inject({ method: 'GET', url: '/api/v1/wa/qr', headers: who.key.all });
    assertApiError(apiKeyQr, 403, 'forbidden');
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);
    assert.ok(!health.body.includes('qr') && !health.body.includes('pairing'));
  });
});
