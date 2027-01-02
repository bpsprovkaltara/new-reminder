import { randomBytes, randomUUID } from 'node:crypto';

import { env } from '../config/env';
import * as db from '../db/database';
import { hashApiKey, toPublicApiKey } from '../repositories/api-key.repository';
import { HttpError } from '../web/http';
import { assertPublicHttpUrl, CallbackDnsUnavailableError, isValidCallbackUrl } from './notification-webhook.service';
import { encryptWebhookSecret, generateWebhookSecret } from './webhook-secret-crypto';
import { resolveDefaultSenderBotId } from './whatsapp-bot.service';

const APP_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export type ApiKeyInput = {
  name?: string;
  scopes?: string[];
  /** Null or blank clears an optional field. */
  appCode?: string | null;
  appLabel?: string | null;
  defaultCallbackUrl?: string | null;
  botId?: string;
};

async function validateAssignedBotId(rawBotId: string): Promise<string> {
  const botId = rawBotId.trim();
  if (!botId) throw new HttpError(400, 'invalid_bot_id');
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  if (bot.status !== 'active') throw new HttpError(409, 'bot_pending_pairing');
  return bot.id;
}

function parseAppCode(raw: string | null | undefined): string | null {
  const code = raw?.trim().toLowerCase() || null;
  if (code && !APP_CODE_RE.test(code)) throw new HttpError(400, 'invalid_app_code');
  return code;
}

function parseAppLabel(raw: string | null | undefined): string | null {
  const label = raw?.trim() || null;
  if (label && label.length > 40) throw new HttpError(400, 'invalid_app_label');
  return label;
}

async function parseCallbackUrl(raw: string | null | undefined): Promise<string | null> {
  const url = raw?.trim() || null;
  if (!url) return null;
  if (!isValidCallbackUrl(url)) throw new HttpError(400, 'invalid_callback_url');
  try {
    await assertPublicHttpUrl(url, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
  } catch (error) {
    if (error instanceof CallbackDnsUnavailableError) throw new HttpError(503, 'callback_dns_unavailable');
    throw new HttpError(400, 'unsafe_callback_url');
  }
  return url;
}

/** The only answer that ever carries the key; the database keeps its hash. */
export async function createApiKey(
  { generateWebhookSecret: wantsSecret, ...input }: ApiKeyInput & { generateWebhookSecret?: boolean },
  adminId: string,
) {
  const name = input.name?.trim();
  if (!name) throw new HttpError(400, 'name_required');
  const appCode = parseAppCode(input.appCode);
  const appLabel = parseAppLabel(input.appLabel) ?? appCode?.toUpperCase() ?? null;
  const defaultCallbackUrl = await parseCallbackUrl(input.defaultCallbackUrl);
  const botId =
    input.botId !== undefined
      ? await validateAssignedBotId(input.botId)
      : await resolveDefaultSenderBotId();

  // An app profile gets a webhook secret unless the admin declines one.
  const webhookSecret = (wantsSecret ?? Boolean(appCode)) ? generateWebhookSecret() : null;
  const id = randomUUID();
  const key = `nrk_${randomBytes(24).toString('base64url')}`;
  const created = await db.createApiKeyRecord({
    id,
    name,
    keyPrefix: key.slice(0, 12),
    keyHash: hashApiKey(key),
    scopes: input.scopes?.length ? input.scopes : ['read', 'write'],
    createdByAdminId: adminId,
    appCode,
    appLabel,
    defaultCallbackUrl,
    webhookSecretEnc: webhookSecret && encryptWebhookSecret(webhookSecret),
    webhookSecretUpdatedAt: webhookSecret ? new Date() : null,
    botId,
  });
  await db.writeAdminAudit({
    actorAdminId: adminId,
    action: 'api_key_create',
    targetType: 'api_key',
    targetId: id,
    metadata: { appCode, appLabel, botId, hasWebhookSecret: webhookSecret !== null },
  });
  return { ...toPublicApiKey(created), key, ...(webhookSecret && { webhookSecret }) };
}

/** Changes only the fields that are present. */
export async function updateApiKey(id: string, input: ApiKeyInput, adminId: string) {
  const changes: ApiKeyInput = {};
  if (input.name !== undefined) {
    changes.name = input.name.trim();
    if (!changes.name) throw new HttpError(400, 'name_required');
  }
  if (input.scopes !== undefined) {
    if (input.scopes.length === 0) throw new HttpError(400, 'scopes_required');
    changes.scopes = input.scopes;
  }
  if (input.appCode !== undefined) changes.appCode = parseAppCode(input.appCode);
  if (input.appLabel !== undefined) changes.appLabel = parseAppLabel(input.appLabel);
  if (input.defaultCallbackUrl !== undefined) {
    changes.defaultCallbackUrl = await parseCallbackUrl(input.defaultCallbackUrl);
  }
  if (input.botId !== undefined) {
    changes.botId = await validateAssignedBotId(input.botId);
  }

  const updated = await db.updateApiKeyProfile(id, changes);
  if (!updated) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    actorAdminId: adminId,
    action: 'api_key_update',
    targetType: 'api_key',
    targetId: id,
    metadata: {
      changedFields: Object.keys(changes),
      ...(changes.botId ? { botId: changes.botId } : {}),
    },
  });
  return toPublicApiKey(updated);
}

/** Replaces the webhook secret; this answer is the only one that carries the new one. */
export async function rotateWebhookSecret(id: string, adminId: string) {
  const webhookSecret = generateWebhookSecret();
  const now = new Date();
  const updated = await db.rotateApiKeyWebhookSecret(id, encryptWebhookSecret(webhookSecret), now);
  if (!updated) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    actorAdminId: adminId,
    action: 'api_key_rotate_webhook_secret',
    targetType: 'api_key',
    targetId: id,
    metadata: { appCode: updated.appCode },
  });
  return { id: updated.id, webhookSecret, webhookSecretUpdatedAt: now.toISOString() };
}

export async function revokeApiKey(id: string, adminId: string): Promise<void> {
  if (!(await db.revokeApiKeyById(id))) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    actorAdminId: adminId,
    action: 'api_key_revoke',
    targetType: 'api_key',
    targetId: id,
    metadata: {},
  });
}
