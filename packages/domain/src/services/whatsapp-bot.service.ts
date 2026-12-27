import { randomBytes } from 'node:crypto';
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
import {
  readBotQrFromWorker,
  readBotSnapshotsFromWorker,
  requestBotDisconnectOnWorker,
  requestBotReconnectOnWorker,
  type WaSessionSnapshot,
} from '../web/wa-status-proxy';
import type { WaQrPayload } from '../modules/whatsapp/qr';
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
  hasPerBotSnapshot = false,
): WhatsappBotSummary {
  const isPrimarySession = hasPerBotSnapshot || bot.sessionId === getSessionId();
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
  const [bots, primaryBotId, snapshotsMap] = await Promise.all([
    db.listWhatsappBots(),
    db.getPrimaryWhatsappBotId(),
    readBotSnapshotsFromWorker(),
  ]);
  return {
    primaryBotId,
    bots: bots.map((bot) => {
      const perBot = snapshotsMap ? (snapshotsMap[bot.id] ?? null) : null;
      const fallback = snapshotsMap === null ? null : (perBot ?? { state: 'connecting', isReady: false });
      return toWhatsappBotSummary(bot, primaryBotId, fallback, true);
    }),
  };
}

export async function getWhatsappBotWithLiveStatus(
  id: string,
): Promise<WhatsappBotSummary | null> {
  await adoptOriginalWhatsappBot();
  const [bot, primaryBotId, snapshotsMap] = await Promise.all([
    db.getWhatsappBotById(id),
    db.getPrimaryWhatsappBotId(),
    readBotSnapshotsFromWorker(id),
  ]);
  if (!bot) return null;
  const snap = snapshotsMap ? (snapshotsMap[bot.id] ?? { state: 'connecting', isReady: false }) : null;
  return toWhatsappBotSummary(bot, primaryBotId, snap, true);
}

/**
 * Verifies the authenticated WhatsApp phone number before enabling traffic on a bot.
 * - Rejects missing/invalid numbers (`invalid_authenticated_phone`).
 * - Rejects a different number when the bot is already paired (`phone_mismatch`) without overwriting credentials.
 * - Rejects a number already owned by another bot (`duplicate_phone`) without overwriting credentials.
 * - Promotes a `pending_pairing` bot to `active` on first valid pairing.
 * - Preserves history and assignments when reconnecting the same number.
 */
export async function verifyAuthenticatedBotPhone(
  botId: string,
  rawAuthenticatedPhone: string | null | undefined,
): Promise<{ ok: true; phone: string } | { ok: false; error: 'bot_not_found' | 'bot_disabled' | 'invalid_authenticated_phone' | 'phone_mismatch' | 'duplicate_phone' }> {
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) return { ok: false, error: 'bot_not_found' };
  if (bot.status === 'disabled') return { ok: false, error: 'bot_disabled' };

  const normalized = normalizeBotPhone(rawAuthenticatedPhone);
  if (!normalized) return { ok: false, error: 'invalid_authenticated_phone' };

  if (bot.phone && bot.phone !== normalized) {
    return { ok: false, error: 'phone_mismatch' };
  }

  const owner = await db.getWhatsappBotByPhone(normalized);
  if (owner && owner.id !== bot.id) {
    return { ok: false, error: 'duplicate_phone' };
  }

  if (!bot.phone || bot.status === 'pending_pairing') {
    try {
      await db.markWhatsappBotPaired(bot.id, normalized);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return { ok: false, error: 'duplicate_phone' };
      }
      throw error;
    }
  }
  return { ok: true, phone: normalized };
}

/** Creates a new named bot in `pending_pairing` state with a unique session ID. */
export async function createWhatsappBotAccount(
  rawName: string,
  actorAdminId: string | null,
): Promise<WhatsappBotSummary> {
  await adoptOriginalWhatsappBot();
  const name = normalizeBotName(rawName);
  const sessionId = `bot_${randomBytes(8).toString('hex')}`;
  const created = await db.createWhatsappBot({
    name,
    sessionId,
    phone: null,
    status: 'pending_pairing',
    pairedAt: null,
  });
  await db.writeAdminAudit({
    actorAdminId,
    action: 'whatsapp_bot_create',
    targetType: 'whatsapp_bot',
    targetId: created.id,
    metadata: { name: created.name },
  });
  const [primaryBotId, snapshotsMap] = await Promise.all([
    db.getPrimaryWhatsappBotId(),
    readBotSnapshotsFromWorker(created.id),
  ]);
  const snap = snapshotsMap ? (snapshotsMap[created.id] ?? { state: 'connecting', isReady: false }) : null;
  return toWhatsappBotSummary(created, primaryBotId, snap, true);
}

/** Reads uncached QR/pairing payload for ONE specific bot; never returns another bot's credentials. */
export async function readWhatsappBotQr(
  botId: string,
): Promise<WaQrPayload & { botId: string }> {
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') {
    return {
      botId: bot.id,
      connected: false,
      qr: null,
      dataUrl: null,
      generatedAt: null,
      pairing: { enabled: false, phone: null, code: null, generatedAt: null },
    };
  }
  const payload = await readBotQrFromWorker(bot.id);
  return { ...payload, botId: bot.id };
}

/** Initiates pairing or reconnection for ONE bot without affecting other sessions. */
export async function triggerWhatsappBotReconnect(
  botId: string,
  actorAdminId: string | null,
): Promise<{ ok: true; botId: string }> {
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');

  const ok = await requestBotReconnectOnWorker(bot.id);
  if (!ok) throw new HttpError(502, 'worker_status_unavailable');

  await db.writeAdminAudit({
    actorAdminId,
    action: 'whatsapp_bot_reconnect',
    targetType: 'whatsapp_bot',
    targetId: bot.id,
    metadata: { name: bot.name },
  });
  return { ok: true, botId: bot.id };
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

  const [primaryBotId, snapshotsMap] = await Promise.all([
    db.getPrimaryWhatsappBotId(),
    readBotSnapshotsFromWorker(updated.id),
  ]);
  const snap = snapshotsMap ? (snapshotsMap[updated.id] ?? { state: 'connecting', isReady: false }) : null;
  return toWhatsappBotSummary(updated, primaryBotId, snap, true);
}

/**
 * Disables or reactivates a single bot without affecting other bots' sessions, credentials,
 * or assignments. Disabling closes only this bot's live socket; reactivating never revives
 * deleted or independently paused reminders.
 */
export async function setWhatsappBotEnabled(
  id: string,
  enabled: boolean,
  actorAdminId: string | null,
): Promise<WhatsappBotSummary> {
  const existing = await db.getWhatsappBotById(id);
  if (!existing) throw new HttpError(404, 'bot_not_found');

  if (enabled && !existing.phone) {
    throw new HttpError(409, 'bot_pending_pairing');
  }

  const nextStatus: WhatsappBotStatus = enabled ? 'active' : 'disabled';
  const changed = existing.status !== nextStatus;
  const updated = changed ? await db.updateWhatsappBotStatus(existing.id, nextStatus) : existing;

  if (!enabled) {
    await requestBotDisconnectOnWorker(updated.id).catch(() => false);
  } else if (changed) {
    await requestBotReconnectOnWorker(updated.id).catch(() => false);
  }

  if (changed) {
    await db.writeAdminAudit({
      actorAdminId,
      action: enabled ? 'whatsapp_bot_enable' : 'whatsapp_bot_disable',
      targetType: 'whatsapp_bot',
      targetId: updated.id,
      metadata: { name: updated.name, previousStatus: existing.status, status: updated.status },
    });
  }

  const [primaryBotId, snapshotsMap] = await Promise.all([
    db.getPrimaryWhatsappBotId(),
    readBotSnapshotsFromWorker(updated.id),
  ]);
  const snap = snapshotsMap ? (snapshotsMap[updated.id] ?? { state: 'connecting', isReady: false }) : null;
  return toWhatsappBotSummary(updated, primaryBotId, snap, true);
}

export async function updateWhatsappBot(
  id: string,
  patch: { name?: string; enabled?: boolean },
  actorAdminId: string | null,
): Promise<WhatsappBotSummary> {
  if (patch.name === undefined && patch.enabled === undefined) {
    throw new HttpError(400, 'validation_error');
  }
  let summary: WhatsappBotSummary | null = null;
  if (patch.name !== undefined) {
    summary = await renameWhatsappBot(id, patch.name, actorAdminId);
  }
  if (patch.enabled !== undefined) {
    summary = await setWhatsappBotEnabled(id, patch.enabled, actorAdminId);
  }
  return summary!;
}

/**
 * Designates one active, paired bot as the sole primary bot for future unassigned
 * system messages (health reports and unkeyed admin notifications).
 * Never alters existing reminders, API keys, or already-queued work.
 */
export async function setPrimaryWhatsappBotSelection(
  botId: string,
  actorAdminId: string | null,
): Promise<{ primaryBotId: string; bot: WhatsappBotSummary }> {
  const targetId = botId.trim();
  if (!targetId) throw new HttpError(400, 'validation_error');

  const bot = await db.getWhatsappBotById(targetId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  if (bot.status !== 'active' || !bot.phone) throw new HttpError(409, 'bot_pending_pairing');

  const previousPrimaryBotId = await db.getPrimaryWhatsappBotId();
  const primaryBotId = await db.setPrimaryWhatsappBot(bot.id);

  if (previousPrimaryBotId !== primaryBotId) {
    await db.writeAdminAudit({
      actorAdminId,
      action: 'whatsapp_bot_set_primary',
      targetType: 'whatsapp_bot',
      targetId: bot.id,
      metadata: {
        previousPrimaryBotId,
        primaryBotId,
        name: bot.name,
      },
    });
  }

  const snapshotsMap = await readBotSnapshotsFromWorker(bot.id);
  const snap = snapshotsMap ? (snapshotsMap[bot.id] ?? { state: 'connecting', isReady: false }) : null;
  return {
    primaryBotId,
    bot: toWhatsappBotSummary(bot, primaryBotId, snap, true),
  };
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
