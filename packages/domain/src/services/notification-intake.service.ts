import type { NotificationStatus } from '@prisma/client';
import type { Notification } from '@new-reminder/shared';
import { env } from '../config/env';
import * as db from '../db/database';
import type { OutboundPriority } from '../infra/wave-pool';
import { enqueueNotification, resolveWebhookSigningSecret } from '../queues/notification-queue';
import { auditActor, type WebAuth } from '../web/auth';
import { HttpError } from '../web/http';
import { mapNotificationOut } from '../web/mappers';
import { assertPublicHttpUrl, CallbackDnsUnavailableError, isValidCallbackUrl } from './notification-webhook.service';
import { operationalSettings } from './operational-settings.service';
import { WebhookSecretUnreadableError } from './webhook-secret-crypto';
import { resolveDefaultSenderBotId } from './whatsapp-bot.service';
import {
  formatNotificationEnvelope,
  parseRecipientSelector,
  resolveNotificationRecipient,
  type NormalizedRecipientSelector,
  type ResolvedRecipientUser,
} from './recipient-resolver.service';

const MAX_TOPIC_LENGTH = 80;
const MAX_BATCH_ITEMS = 100;
/** Kept and returned in place of a sensitive text, so a login code cannot be read back here. */
const HIDDEN_MESSAGE = '[isi pesan disembunyikan]';

/** What an application sends; blank text means "not given". */
export type NotificationInput = {
  phone?: string;
  recipient?: { menaraPegawaiId?: string; nip?: string; phone?: string };
  message?: string;
  topic?: string;
  callbackUrl?: string;
  idempotencyKey?: string;
  priority?: string;
  sensitive?: boolean;
};

/** Topic, priority, callback and sensitive apply to the items that do not name their own. */
export type NotificationBatchInput = Pick<NotificationInput, 'topic' | 'priority' | 'callbackUrl' | 'sensitive'> & {
  items?: NotificationInput[];
};

type Accepted = { notification: Notification | { id: string; status: 'QUEUED' }; deduplicated: boolean };

type BatchResult =
  | ({ index: number; ok: true } & Accepted)
  | { index: number; ok: false; error: string; idempotencyKey?: string };

function parsePriority(raw: string | undefined, fallback: OutboundPriority): OutboundPriority {
  const priority = raw?.trim() || fallback;
  if (priority !== 'urgent' && priority !== 'normal') throw new HttpError(400, 'invalid_priority');
  return priority;
}

function parseTopic(raw: string | undefined): string | null {
  const topic = raw?.trim() || null;
  if (topic && topic.length > MAX_TOPIC_LENGTH) throw new HttpError(400, 'invalid_topic');
  return topic;
}

const namesRecipient = (input: NotificationInput) => Boolean(input.phone?.trim() || input.recipient);

/** The text as WhatsApp shows it, with the application's header. */
async function formatMessage(message: string, topic: string | null, auth: WebAuth): Promise<string> {
  const maxLength = await operationalSettings.get('gateway.maxMessageLength');
  const formatted = formatNotificationEnvelope(message, auth.kind === 'apiKey' ? auth.appLabel : null, topic);
  if (message.length > maxLength || formatted.length > maxLength) {
    throw new HttpError(400, 'message_too_long', { maxLength });
  }
  return formatted;
}

function parseRecipient(input: NotificationInput): NormalizedRecipientSelector {
  const parsed = parseRecipientSelector(input);
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  return parsed.selector;
}

async function findRecipient(selector: NormalizedRecipientSelector): Promise<ResolvedRecipientUser> {
  const resolved = await resolveNotificationRecipient(selector);
  if (!resolved.ok) throw new HttpError(400, resolved.error);
  return resolved.user;
}

/** Checked again by the webhook worker: the host may resolve elsewhere by then. */
async function assertCallbackUrl(url: string): Promise<void> {
  if (!isValidCallbackUrl(url)) throw new HttpError(400, 'invalid_callback_url');
  try {
    await assertPublicHttpUrl(url, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
  } catch (error) {
    if (error instanceof CallbackDnsUnavailableError) throw new HttpError(503, 'callback_dns_unavailable');
    throw new HttpError(400, 'unsafe_callback_url');
  }
}

/** The caller's own URL, else the application's, else the server's. */
async function resolveCallbackUrl(raw: string | undefined, auth: WebAuth): Promise<string | null> {
  const appDefault = auth.kind === 'apiKey' ? auth.defaultCallbackUrl?.trim() : undefined;
  const url = raw?.trim() || appDefault || env.NOTIFY_DEFAULT_CALLBACK_URL.trim() || null;
  if (url) await assertCallbackUrl(url);
  return url;
}

/** Keys belong to one application, so two applications may use the same key. */
async function findDuplicate(idempotencyKey: string, auth: WebAuth): Promise<Accepted | null> {
  const row = await db.getNotificationByIdempotencyKey(idempotencyKey, auditActor(auth).actorApiKeyId);
  return row && { notification: mapNotificationOut(row), deduplicated: true };
}

/** The worker never sends an unsigned callback, so refuse now instead of losing it later. */
async function assertCallbackCanBeSigned(apiKeyId: string | null): Promise<void> {
  const secret = await resolveWebhookSigningSecret(apiKeyId).catch((error: unknown) => {
    if (error instanceof WebhookSecretUnreadableError) return '';
    throw error;
  });
  if (!secret) throw new HttpError(409, 'callback_secret_missing');
}

/** Returns the new notification's ID. */
async function queueNotification(
  user: ResolvedRecipientUser,
  fields: { message: string; topic: string | null; idempotencyKey: string | null; callbackUrl: string | null },
  { priority, sensitive }: { priority: OutboundPriority; sensitive: boolean },
  auth: WebAuth,
): Promise<string> {
  const { phone } = user;
  const { actorApiKeyId } = auditActor(auth);
  if (fields.callbackUrl) await assertCallbackCanBeSigned(actorApiKeyId);
  const senderBotId =
    auth.kind === 'apiKey'
      ? (auth.botId ?? (await resolveDefaultSenderBotId()))
      : await resolveDefaultSenderBotId();
  const senderBot = await db.getWhatsappBotById(senderBotId).catch(() => null);
  if (!senderBot) {
    throw new HttpError(409, 'sender_not_found');
  }
  if (senderBot.status === 'disabled') {
    throw new HttpError(409, 'bot_disabled');
  }
  if (senderBot.status !== 'active') {
    throw new HttpError(409, 'bot_pending_pairing');
  }

  const { id } = await db.createNotificationQueued({
    phone,
    ...fields,
    message: sensitive ? HIDDEN_MESSAGE : fields.message,
    createdByApiKeyId: actorApiKeyId,
    botId: senderBotId,
  });
  const trusted =
    typeof db.isUserVerifiedForBot === 'function'
      ? await db.isUserVerifiedForBot(phone, senderBotId).catch(() => user.contactTrust === 'verified')
      : user.contactTrust === 'verified';
  try {
    await enqueueNotification({
      notificationId: id,
      phone,
      message: fields.message,
      callbackUrl: fields.callbackUrl,
      priority,
      sensitive,
      trusted,
      botId: senderBotId,
    });
  } catch (error) {
    await db.markNotificationFailedEnqueue(id, error instanceof Error ? error.message : String(error));
    throw new HttpError(503, 'enqueue_failed', { id });
  }
  return id;
}

async function acceptedNotification(id: string): Promise<Accepted> {
  const row = await db.getNotification(id);
  return { notification: row ? mapNotificationOut(row) : { id, status: 'QUEUED' }, deduplicated: false };
}

/** Queues one message, or returns the one this idempotency key already created. */
export async function createNotification(input: NotificationInput, auth: WebAuth): Promise<Accepted> {
  const priority = parsePriority(input.priority, 'normal');
  const topic = parseTopic(input.topic);
  const sensitive = input.sensitive ?? false;
  const message = input.message?.trim();
  if (!message || !namesRecipient(input)) throw new HttpError(400, 'phone_message_required');
  const formatted = await formatMessage(message, topic, auth);
  const user = await findRecipient(parseRecipient(input));

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const duplicate = idempotencyKey && (await findDuplicate(idempotencyKey, auth));
  if (duplicate) return duplicate;

  const callbackUrl = await resolveCallbackUrl(input.callbackUrl, auth);
  const id = await queueNotification(user, { message: formatted, topic, idempotencyKey, callbackUrl }, { priority, sensitive }, auth);
  // Before the read below: the message is queued, so it is audited even if that read fails.
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'notification_create',
    targetType: 'notification',
    targetId: id,
    metadata: { phone: user.phone, topic, priority, ...(sensitive && { sensitive }) },
  });
  return acceptedNotification(id);
}

type BatchDefaults = { priority: OutboundPriority; topic: string | null; callbackUrl: string | null; sensitive: boolean };

/** Unlike a single notification, the key is looked up before the recipient: a replayed batch needs no Menara sync. */
async function createBatchItem(
  item: NotificationInput,
  idempotencyKey: string,
  defaults: BatchDefaults,
  auth: WebAuth,
): Promise<Accepted> {
  if (!idempotencyKey) throw new HttpError(400, 'idempotency_key_required');
  const message = item.message?.trim();
  if (!message) throw new HttpError(400, 'message_required');
  const priority = parsePriority(item.priority, defaults.priority);
  const topic = parseTopic(item.topic) ?? defaults.topic;
  const sensitive = item.sensitive ?? defaults.sensitive;
  const formatted = await formatMessage(message, topic, auth);
  if (!namesRecipient(item)) throw new HttpError(400, 'invalid_recipient');
  const selector = parseRecipient(item);

  const duplicate = await findDuplicate(idempotencyKey, auth);
  if (duplicate) return duplicate;

  const user = await findRecipient(selector);
  const ownCallbackUrl = item.callbackUrl?.trim();
  if (ownCallbackUrl) await assertCallbackUrl(ownCallbackUrl);
  const callbackUrl = ownCallbackUrl || defaults.callbackUrl;
  return acceptedNotification(
    await queueNotification(user, { message: formatted, topic, idempotencyKey, callbackUrl }, { priority, sensitive }, auth),
  );
}

/** Queues the items one by one; a refused item does not stop the others. */
export async function createNotificationBatch(
  { items, ...input }: NotificationBatchInput,
  auth: WebAuth,
): Promise<{
  summary: { total: number; queued: number; deduplicated: number; failed: number };
  results: BatchResult[];
}> {
  if (!items?.length) throw new HttpError(400, 'batch_items_required');
  if (items.length > MAX_BATCH_ITEMS) throw new HttpError(400, 'batch_too_large', { maxItems: MAX_BATCH_ITEMS });
  const defaults: BatchDefaults = {
    priority: parsePriority(input.priority, 'normal'),
    topic: parseTopic(input.topic),
    callbackUrl: await resolveCallbackUrl(input.callbackUrl, auth),
    sensitive: input.sensitive ?? false,
  };

  const results: BatchResult[] = [];
  const summary = { total: items.length, queued: 0, deduplicated: 0, failed: 0 };
  for (const [index, item] of items.entries()) {
    const idempotencyKey = item.idempotencyKey?.trim() ?? '';
    try {
      const accepted = await createBatchItem(item, idempotencyKey, defaults, auth);
      summary[accepted.deduplicated ? 'deduplicated' : 'queued'] += 1;
      results.push({ index, ok: true, ...accepted });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      summary.failed += 1;
      results.push({ index, ok: false, error: error.code, ...(idempotencyKey && { idempotencyKey }) });
    }
  }

  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'notification_batch_create',
    targetType: 'notification',
    targetId: null,
    metadata: summary,
  });
  return { summary, results };
}

/** An application sees only what it sent itself; an admin sees everything. */
export async function getNotification(id: string, auth: WebAuth): Promise<Notification> {
  const row = await db.getNotification(id);
  if (!row || (auth.kind === 'apiKey' && row.createdByApiKeyId !== auth.keyId)) throw new HttpError(404, 'not_found');
  return mapNotificationOut(row);
}

export async function listNotifications(
  filter: { phone?: string; status?: string; take: number; cursor?: string },
  auth: WebAuth,
): Promise<{ items: Notification[]; nextCursor: string | null }> {
  const { items, nextCursor } = await db.listNotificationsPaged(
    {
      phone: filter.phone,
      status: filter.status as NotificationStatus | undefined,
      createdByApiKeyId: auth.kind === 'apiKey' ? auth.keyId : undefined,
    },
    filter.take,
    filter.cursor,
  );
  return { items: items.map(mapNotificationOut), nextCursor };
}
