import type { WhatsappBotStatus } from '@prisma/client';
import type {
  WhatsappBotConnectionState,
  WhatsappBotListResponse,
  WhatsappBotSummary,
} from '@new-reminder/shared';
import * as db from '../db/database';
import { getPrisma } from '../infra/prisma';
import * as waAuthRepo from '../repositories/wa-auth.repository';
import type { WhatsappBotRecord } from '../repositories/whatsapp-bot.repository';
import { env } from '../config/env';
import { getSessionId, normalizePairingPhone } from '../modules/whatsapp/util';
import { readWaSessionSnapshot, type WaSessionSnapshot } from '../web/wa-status-proxy';
import { HttpError } from '../web/http';

export const DEFAULT_BOT_ID = 'bot_default';
export const DEFAULT_BOT_NAME = 'Bot Utama';
export const BOT_NAME_MAX_LENGTH = 80;

const VALID_CONNECTION_STATES = new Set<WhatsappBotConnectionState>([
  'connecting',
  'qr',
  'pairing',
  'ready',
  'logged_out',
  'exhausted',
  'disabled',
  'unreachable',
]);

export class BotNotReadyToSendError extends Error {
  constructor(
    readonly code: 'bot_pending_pairing' | 'bot_disabled',
    readonly botId: string,
  ) {
    super(`WhatsApp bot ${botId} cannot send (${code})`);
    this.name = 'BotNotReadyToSendError';
  }
}

/**
 * Pure parser: extracts a normalized WhatsApp phone number (digits, leading 0 -> 62)
 * from a Baileys `creds` JSON string without mutating credentials.
 */
export function extractPhoneFromAuthCreds(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as { me?: { id?: unknown } } | null;
    const rawJid = typeof parsed?.me?.id === 'string' ? parsed.me.id.trim() : '';
    if (!rawJid) return null;
    const userPart = rawJid.split('@')[0] ?? '';
    const phonePart = userPart.split(':')[0] ?? '';
    const normalized = normalizePairingPhone(phonePart);
    if (!normalized || normalized.length < 8 || normalized.length > 15) return null;
    return normalized;
  } catch {
    return null;
  }
}

export function normalizeBotPhone(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const normalized = normalizePairingPhone(raw);
  if (!normalized || normalized.length < 8 || normalized.length > 15) return null;
  return normalized;
}

/** A pending pairing or disabled bot cannot send messages. */
export function canBotSend(bot: Pick<WhatsappBotRecord, 'status' | 'phone'>): boolean {
  return bot.status === 'active' && Boolean(bot.phone);
}

export function assertBotCanSend(bot: Pick<WhatsappBotRecord, 'id' | 'status' | 'phone'>): void {
  if (bot.status === 'disabled') {
    throw new BotNotReadyToSendError('bot_disabled', bot.id);
  }
  if (!canBotSend(bot)) {
    throw new BotNotReadyToSendError('bot_pending_pairing', bot.id);
  }
}

export function normalizeBotName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > BOT_NAME_MAX_LENGTH) {
    throw new HttpError(400, 'validation_error');
  }
  return trimmed;
}

function toConnectionState(
  bot: WhatsappBotRecord,
  liveSnapshot: WaSessionSnapshot | null,
  isPrimarySession: boolean,
): { connectionState: WhatsappBotConnectionState; isReady: boolean } {
  if (bot.status === 'disabled') {
    return { connectionState: 'disabled', isReady: false };
  }
  if (!isPrimarySession) {
    return { connectionState: 'connecting', isReady: false };
  }
  if (!liveSnapshot) {
    return { connectionState: 'unreachable', isReady: false };
  }
  const state = VALID_CONNECTION_STATES.has(liveSnapshot.state as WhatsappBotConnectionState)
    ? (liveSnapshot.state as WhatsappBotConnectionState)
    : 'connecting';
  return { connectionState: state, isReady: liveSnapshot.isReady };
}

export function toWhatsappBotSummary(
  bot: WhatsappBotRecord,
  primaryBotId: string | null,
  liveSnapshot: WaSessionSnapshot | null,
): WhatsappBotSummary {
  const isPrimarySession = bot.sessionId === getSessionId();
  const { connectionState, isReady } = toConnectionState(bot, liveSnapshot, isPrimarySession);
  return {
    id: bot.id,
    name: bot.name,
    phone: bot.phone,
    enabled: bot.status === 'active',
    adminState: bot.status as WhatsappBotStatus,
    isPrimary: bot.id === primaryBotId,
    connectionState,
    isReady,
    pairedAt: bot.pairedAt ? bot.pairedAt.toISOString() : null,
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export type AdoptOriginalBotOptions = {
  sessionId?: string;
  defaultName?: string;
  fallbackPhone?: string | null;
};

/**
 * Repeatable, idempotent adoption of the original single-account WhatsApp session.
 * - Preserves existing `whatsapp_auth_state` credentials untouched.
 * - Preserves an existing bot's id, admin-edited name, and administrative state.
 * - Promotes a `pending_pairing` original bot to `active` once paired credentials appear.
 * - Sets the singleton primary-bot reference only if none exists yet.
 */
export async function adoptOriginalWhatsappBot(
  options: AdoptOriginalBotOptions = {},
): Promise<{ bot: WhatsappBotRecord; primaryBotId: string; created: boolean }> {
  const sessionId = options.sessionId?.trim() || env.BAILEYS_SESSION_ID || 'default';
  const credsRaw = await waAuthRepo.waAuthGet(sessionId, 'creds');
  const credsPhone = extractPhoneFromAuthCreds(credsRaw);
  const resolvedPhone = credsPhone ?? normalizeBotPhone(options.fallbackPhone);

  let existing = await db.getWhatsappBotBySessionId(sessionId);
  if (existing) {
    if (existing.status === 'pending_pairing' && resolvedPhone) {
      const owner = await db.getWhatsappBotByPhone(resolvedPhone);
      if (!owner || owner.id === existing.id) {
        existing = await db.markWhatsappBotPaired(existing.id, resolvedPhone);
      }
    }
    const primaryBotId = await db.ensurePrimaryWhatsappBotConfig(existing.id);
    return { bot: existing, primaryBotId, created: false };
  }

  // Ensure phone uniqueness if another bot already owns resolvedPhone.
  let initialPhone = resolvedPhone;
  if (initialPhone) {
    const owner = await db.getWhatsappBotByPhone(initialPhone);
    if (owner) initialPhone = null;
  }

  const defaultIdTaken = Boolean(await db.getWhatsappBotById(DEFAULT_BOT_ID));
  try {
    const created = await db.createWhatsappBot({
      id: defaultIdTaken ? undefined : DEFAULT_BOT_ID,
      name: options.defaultName?.trim() || DEFAULT_BOT_NAME,
      sessionId,
      phone: initialPhone,
      status: initialPhone ? 'active' : 'pending_pairing',
      pairedAt: initialPhone ? new Date() : null,
    });
    const primaryBotId = await db.ensurePrimaryWhatsappBotConfig(created.id);
    return { bot: created, primaryBotId, created: true };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const winner = await db.getWhatsappBotBySessionId(sessionId);
    if (!winner) throw error;
    const primaryBotId = await db.ensurePrimaryWhatsappBotConfig(winner.id);
    return { bot: winner, primaryBotId, created: false };
  }
}

export async function listWhatsappBotsWithLiveStatus(): Promise<WhatsappBotListResponse> {
  await adoptOriginalWhatsappBot();
  const [bots, primaryBotId, liveSnapshot] = await Promise.all([
    db.listWhatsappBots(),
    db.getPrimaryWhatsappBotId(),
    readWaSessionSnapshot(),
  ]);
  return {
    primaryBotId,
    bots: bots.map((bot) => toWhatsappBotSummary(bot, primaryBotId, liveSnapshot)),
  };
}

export async function getWhatsappBotWithLiveStatus(
  id: string,
): Promise<WhatsappBotSummary | null> {
  await adoptOriginalWhatsappBot();
  const [bot, primaryBotId, liveSnapshot] = await Promise.all([
    db.getWhatsappBotById(id),
    db.getPrimaryWhatsappBotId(),
    readWaSessionSnapshot(),
  ]);
  if (!bot) return null;
  return toWhatsappBotSummary(bot, primaryBotId, liveSnapshot);
}

export async function renameWhatsappBot(
  id: string,
  rawName: string,
  actorAdminId: string | null,
): Promise<WhatsappBotSummary> {
  const name = normalizeBotName(rawName);
  const existing = await db.getWhatsappBotById(id);
  if (!existing) throw new HttpError(404, 'bot_not_found');

  const updated =
    existing.name === name ? existing : await db.updateWhatsappBotName(existing.id, name);

  if (existing.name !== name) {
    await db.writeAdminAudit({
      actorAdminId,
      action: 'whatsapp_bot_rename',
      targetType: 'whatsapp_bot',
      targetId: updated.id,
      metadata: {
        previousName: existing.name,
        name: updated.name,
      },
    });
  }

  const [primaryBotId, liveSnapshot] = await Promise.all([
    db.getPrimaryWhatsappBotId(),
    readWaSessionSnapshot(),
  ]);
  return toWhatsappBotSummary(updated, primaryBotId, liveSnapshot);
}

export type BackfillSenderBindingsResult = {
  originalBotId: string;
  reminderDefinitions: number;
  apiKeys: number;
  reminderDeliveries: number;
  notifications: number;
  autoResendStates: number;
  pendingReminderContexts: number;
};

/**
 * Repeatable, additive backfill: binds unbound definitions, API keys, deliveries,
 * notifications, follow-up state, and pending replies to the original bot identity once.
 * Existing assignments (including reassignments) are never overwritten.
 */
export async function backfillSenderBindings(
  options: AdoptOriginalBotOptions = {},
): Promise<BackfillSenderBindingsResult> {
  const { bot } = await adoptOriginalWhatsappBot(options);
  const prisma = getPrisma();
  const [
    reminderDefinitions,
    apiKeys,
    reminderDeliveries,
    notifications,
    autoResendStates,
    pendingReminderContexts,
  ] = await prisma.$transaction([
    prisma.reminderDefinition.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
    prisma.apiKey.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
    prisma.reminderDelivery.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
    prisma.notification.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
    prisma.autoResendState.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
    prisma.pendingReminderContext.updateMany({ where: { botId: null }, data: { botId: bot.id } }),
  ]);
  return {
    originalBotId: bot.id,
    reminderDefinitions: reminderDefinitions.count,
    apiKeys: apiKeys.count,
    reminderDeliveries: reminderDeliveries.count,
    notifications: notifications.count,
    autoResendStates: autoResendStates.count,
    pendingReminderContexts: pendingReminderContexts.count,
  };
}

/** Resolves the default sender bot for newly created unassigned work (current primary). */
export async function resolveDefaultSenderBotId(): Promise<string> {
  const primaryId = await db.getPrimaryWhatsappBotId();
  if (primaryId) return primaryId;
  const adopted = await adoptOriginalWhatsappBot();
  return adopted.primaryBotId;
}

export type ResolvedJobSender =
  | { ok: true; botId: string | null }
  | { ok: false; error: 'sender_conflict' | 'sender_unmatched' };

/**
 * Authoritative sender resolution at worker execution time:
 * - If both job payload and durable row name a sender and disagree -> `sender_conflict` (stop!).
 * - If job payload lacks sender metadata (legacy job) -> resolve from the durable row's `botId`.
 * - If a durable row exists with no sender and job payload has none -> `sender_unmatched` (never fall back to primary!).
 */
export function resolveJobSender(input: {
  payloadBotId?: string | null;
  persistedBotId?: string | null;
  hasPersistedRow: boolean;
}): ResolvedJobSender {
  const payloadId = input.payloadBotId?.trim() || null;
  const persistedId = input.persistedBotId?.trim() || null;

  if (payloadId && persistedId && payloadId !== persistedId) {
    return { ok: false, error: 'sender_conflict' };
  }
  const resolved = payloadId ?? persistedId;
  if (!resolved) {
    if (input.hasPersistedRow) {
      return { ok: false, error: 'sender_unmatched' };
    }
    return { ok: true, botId: null };
  }
  return { ok: true, botId: resolved };
}
