import { describe, expect, test } from 'vitest';
import {
  assertBotCanSend,
  BotNotReadyToSendError,
  canBotSend,
  extractPhoneFromAuthCreds,
  normalizeBotName,
  resolveJobSender,
  toWhatsappBotSummary,
} from '../../packages/domain/src/services/whatsapp-bot.service';
import type { WhatsappBotRecord } from '../../packages/domain/src/repositories/whatsapp-bot.repository';

function makeBot(overrides: Partial<WhatsappBotRecord> = {}): WhatsappBotRecord {
  const now = new Date('2026-12-27T10:00:00.000Z');
  return {
    id: 'bot_default',
    name: 'Bot Utama',
    sessionId: 'default',
    phone: '6281111110001',
    status: 'active',
    pairedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('whatsapp-bot.service (unit)', () => {
  test('extractPhoneFromAuthCreds extracts normalized Indonesian phone from Baileys creds JSON', () => {
    expect(
      extractPhoneFromAuthCreds(JSON.stringify({ me: { id: '6281234567890:14@s.whatsapp.net' } })),
    ).toBe('6281234567890');
    expect(
      extractPhoneFromAuthCreds(JSON.stringify({ me: { id: '081234567890@s.whatsapp.net' } })),
    ).toBe('6281234567890');
    expect(extractPhoneFromAuthCreds(JSON.stringify({ me: { id: '123' } }))).toBeNull();
    expect(extractPhoneFromAuthCreds('{invalid-json')).toBeNull();
    expect(extractPhoneFromAuthCreds(null)).toBeNull();
  });

  test('canBotSend and assertBotCanSend reject pending_pairing and disabled bots', () => {
    const active = makeBot();
    expect(canBotSend(active)).toBe(true);
    expect(() => assertBotCanSend(active)).not.toThrow();

    const pending = makeBot({ status: 'pending_pairing', phone: null, pairedAt: null });
    expect(canBotSend(pending)).toBe(false);
    expect(() => assertBotCanSend(pending)).toThrow(BotNotReadyToSendError);

    const activeNoPhone = makeBot({ status: 'active', phone: null });
    expect(canBotSend(activeNoPhone)).toBe(false);

    const disabled = makeBot({ status: 'disabled' });
    expect(canBotSend(disabled)).toBe(false);
    try {
      assertBotCanSend(disabled);
      expect.unreachable('expected disabled bot to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(BotNotReadyToSendError);
      expect((err as BotNotReadyToSendError).code).toBe('bot_disabled');
    }
  });

  test('normalizeBotName trims whitespace and rejects empty or overly long names', () => {
    expect(normalizeBotName('  Bot Absensi  ')).toBe('Bot Absensi');
    expect(() => normalizeBotName('   ')).toThrow();
    expect(() => normalizeBotName('x'.repeat(81))).toThrow();
  });

  test('toWhatsappBotSummary keeps administrative state separate from live connection state', () => {
    const activeDisconnected = toWhatsappBotSummary(
      makeBot({ status: 'active' }),
      'bot_default',
      { state: 'connecting', isReady: false },
    );
    expect(activeDisconnected.enabled).toBe(true);
    expect(activeDisconnected.adminState).toBe('active');
    expect(activeDisconnected.connectionState).toBe('connecting');
    expect(activeDisconnected.isReady).toBe(false);
    expect(activeDisconnected.isPrimary).toBe(true);

    const disabledBot = toWhatsappBotSummary(
      makeBot({ status: 'disabled' }),
      'bot_default',
      { state: 'ready', isReady: true },
    );
    expect(disabledBot.enabled).toBe(false);
    expect(disabledBot.adminState).toBe('disabled');
    expect(disabledBot.connectionState).toBe('disabled');
    expect(disabledBot.isReady).toBe(false);

    const unreachable = toWhatsappBotSummary(makeBot({ status: 'active' }), 'bot_default', null);
    expect(unreachable.enabled).toBe(true);
    expect(unreachable.connectionState).toBe('unreachable');
    expect(unreachable.isReady).toBe(false);
  });

  test('resolveJobSender resolves legacy durable records and rejects unmatched or conflicting senders', () => {
    expect(
      resolveJobSender({ payloadBotId: 'bot_a', persistedBotId: 'bot_a', hasPersistedRow: true }),
    ).toEqual({ ok: true, botId: 'bot_a' });

    // Legacy job without payload metadata resolves through its durable record.
    expect(
      resolveJobSender({ payloadBotId: undefined, persistedBotId: 'bot_a', hasPersistedRow: true }),
    ).toEqual({ ok: true, botId: 'bot_a' });

    // Conflict between payload and durable record stops without fallback.
    expect(
      resolveJobSender({ payloadBotId: 'bot_b', persistedBotId: 'bot_a', hasPersistedRow: true }),
    ).toEqual({ ok: false, error: 'sender_conflict' });

    // Unmatched durable row (null botId + no payload botId) stops without fallback.
    expect(
      resolveJobSender({ payloadBotId: undefined, persistedBotId: null, hasPersistedRow: true }),
    ).toEqual({ ok: false, error: 'sender_unmatched' });

    // Pure synthetic unit test with no persisted row passes through null.
    expect(
      resolveJobSender({ payloadBotId: undefined, persistedBotId: null, hasPersistedRow: false }),
    ).toEqual({ ok: true, botId: null });
  });
});
