import { randomBytes } from 'node:crypto';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import { BULLMQ_PREFIX, duplicateRedis } from '../infra/redis';
import { throttleSend } from '../infra/outbound-throttle';
import {
  allocateWaveSlot,
  computeWaveRelativeExpiresAt,
  type OutboundPriority,
} from '../infra/wave-pool';
import { setNotificationMsgId } from '../infra/notification-msgid-map';
import { isReachOutBlocked } from '../infra/reachout-suppression';
import { env } from '../config/env';
import * as db from '../db/database';
import { wa } from '../modules/whatsapp';
import { logQueue as logger } from '../logger';
import { metrics } from '../metrics';
import {
  assertPublicHttpUrl,
  CallbackDnsUnavailableError,
  buildNotificationWebhookPayload,
  signNotificationWebhookBody,
  UnsafeCallbackUrlError,
} from '../services/notification-webhook.service';
import { operationalSettings } from '../services/operational-settings.service';
import { decryptWebhookSecret, WebhookSecretUnreadableError } from '../services/webhook-secret-crypto';
import {
  resolveDefaultSenderBotId,
  resolveJobSender,
} from '../services/whatsapp-bot.service';

export const NOTIFICATION_QUEUE_NAME = 'notification-outbound';
export const NOTIFICATION_WEBHOOK_QUEUE_NAME = 'notification-webhook';

let botUnavailableRecheckDelayMs = 5_000;

async function deferNotificationUntilBotAvailable(
  job: Job<NotificationJobPayload>,
  token: string | undefined,
  expiresAtMs: number,
  reason: string,
): Promise<never> {
  const remainingMs = expiresAtMs - Date.now();
  if (token && remainingMs > 0) {
    const delayMs = Math.max(50, Math.min(remainingMs, botUnavailableRecheckDelayMs));
    await job.moveToDelayed(Date.now() + delayMs, token);
    throw new DelayedError();
  }
  throw new Error(reason);
}

export type NotificationJobPayload = {
  notificationId: string;
  phone: string;
  message: string;
  expiresAtMs: number;
  botId?: string;
  callbackUrl?: string | null;
  priority?: OutboundPriority;
  waveIndex?: number;
  scheduledReleaseAtMs?: number;
  trusted?: boolean;
  skipColdFooter?: boolean;
};

export type NotificationWebhookJobPayload = {
  notificationId: string;
  phone: string;
  status: 'SENT' | 'FAILED' | 'EXPIRED';
  callbackUrl: string;
  sentAtIso?: string | null;
  error?: string | null;
};

async function touchNotification(
  notificationId: string,
  fn: (id: string) => Promise<void>,
): Promise<void> {
  try {
    await fn(notificationId);
  } catch (err) {
    logger.warn(
      { err, notificationId },
      '[NotificationQueue] Status update failed',
    );
  }
}

async function notificationSlaMs(): Promise<number> {
  const minutes = await operationalSettings.get('gateway.notificationSlaMinutes');
  return minutes * 60 * 1000;
}

let notificationQueueInstance: Queue<NotificationJobPayload> | null = null;
let notificationWorkerInstance: Worker<NotificationJobPayload> | null = null;
let webhookQueueInstance: Queue<NotificationWebhookJobPayload> | null = null;
let webhookWorkerInstance: Worker<NotificationWebhookJobPayload> | null = null;

export function getNotificationQueue(): Queue<NotificationJobPayload> {
  if (!notificationQueueInstance) {
    notificationQueueInstance = new Queue<NotificationJobPayload>(
      NOTIFICATION_QUEUE_NAME,
      {
        connection: duplicateRedis(),
        prefix: BULLMQ_PREFIX,
      },
    );
  }
  return notificationQueueInstance;
}

export function getWebhookQueue(): Queue<NotificationWebhookJobPayload> {
  if (!webhookQueueInstance) {
    webhookQueueInstance = new Queue<NotificationWebhookJobPayload>(
      NOTIFICATION_WEBHOOK_QUEUE_NAME,
      {
        connection: duplicateRedis(),
        prefix: BULLMQ_PREFIX,
      },
    );
  }
  return webhookQueueInstance;
}

export async function enqueueNotificationWebhook(
  params: NotificationWebhookJobPayload,
): Promise<void> {
  const maxAttempts = await operationalSettings.get('gateway.webhookMaxAttempts');
  const jobId = `webhook|${params.notificationId}|${params.status}`;
  await getWebhookQueue().add('deliver', params, {
    jobId,
    attempts: Math.max(1, maxAttempts),
    backoff: { type: 'exponential', delay: 5000 },
  });
}

async function processNotificationJob(
  job: Job<NotificationJobPayload>,
  token?: string,
): Promise<void> {
  const payload = job.data;
  const durableRow = await db.getNotification(payload.notificationId).catch(() => null);
  if (durableRow && durableRow.status !== 'QUEUED') {
    logger.warn(
      { jobId: job.id, notificationId: payload.notificationId, status: durableRow.status },
      '[NotificationQueue] Notification already terminal, skipping duplicate send',
    );
    return;
  }

  const bullJobId = job.id != null ? String(job.id) : undefined;
  if (bullJobId) {
    await touchNotification(payload.notificationId, (id) =>
      db.setNotificationBullJobId(id, bullJobId),
    );
  }

  if (Date.now() > payload.expiresAtMs) {
    logger.warn(
      { jobId: job.id, notificationId: payload.notificationId },
      '[NotificationQueue] Job expired (SLA)',
    );
    await touchNotification(payload.notificationId, (id) =>
      db.updateNotification(id, {
        status: 'EXPIRED',
        lastError: 'sla_expired',
      }),
    );
    metrics.notificationsSent.inc({ status: 'EXPIRED' });
    if (payload.callbackUrl) {
      await enqueueNotificationWebhook({
        notificationId: payload.notificationId,
        phone: payload.phone,
        status: 'EXPIRED',
        callbackUrl: payload.callbackUrl,
        error: 'sla_expired',
      });
    }
    return;
  }

  const resolvedSender = resolveJobSender({
    payloadBotId: payload.botId,
    persistedBotId: durableRow?.botId,
    hasPersistedRow: Boolean(durableRow),
  });
  if (!resolvedSender.ok) {
    logger.error(
      {
        jobId: job.id,
        notificationId: payload.notificationId,
        error: resolvedSender.error,
        payloadBotId: payload.botId ?? null,
        notificationBotId: durableRow?.botId ?? null,
      },
      '[NotificationQueue] Stopping notification due to unmatched or conflicting sender identity',
    );
    await touchNotification(payload.notificationId, (id) =>
      db.updateNotification(id, {
        status: 'FAILED',
        lastError: resolvedSender.error,
      }),
    );
    metrics.notificationsSent.inc({ status: 'FAILED' });
    if (payload.callbackUrl) {
      await enqueueNotificationWebhook({
        notificationId: payload.notificationId,
        phone: payload.phone,
        status: 'FAILED',
        callbackUrl: payload.callbackUrl,
        error: resolvedSender.error,
      });
    }
    return;
  }
  const senderBotId = resolvedSender.botId;
  let senderBot: { id: string; name: string; status: string; phone: string | null } | null = null;
  if (senderBotId && durableRow) {
    senderBot = await db.getWhatsappBotById(senderBotId);
    if (!senderBot) {
      logger.error(
        { jobId: job.id, notificationId: payload.notificationId, botId: senderBotId },
        '[NotificationQueue] Stopping notification because assigned sender bot does not exist',
      );
      await touchNotification(payload.notificationId, (id) =>
        db.updateNotification(id, {
          status: 'FAILED',
          lastError: 'sender_not_found',
        }),
      );
      metrics.notificationsSent.inc({ status: 'FAILED' });
      if (payload.callbackUrl) {
        await enqueueNotificationWebhook({
          notificationId: payload.notificationId,
          phone: payload.phone,
          status: 'FAILED',
          callbackUrl: payload.callbackUrl,
          error: 'sender_not_found',
        });
      }
      return;
    }
  }

  // Always recheck fresh DB status + live connection before sending:
  // hold disabled or temporarily disconnected work with bounded delay until original deadline.
  if (senderBot && senderBot.status !== 'active') {
    await deferNotificationUntilBotAvailable(
      job,
      token,
      payload.expiresAtMs,
      `WhatsApp not ready (${senderBot.status})`,
    );
  }
  const botReady = senderBotId ? wa.isBotReady(senderBotId) : wa.getIsReady();
  if (!botReady) {
    await deferNotificationUntilBotAvailable(job, token, payload.expiresAtMs, 'WhatsApp not ready');
  }

  if (await isReachOutBlocked(payload.phone, senderBotId)) {
    logger.warn(
      { notificationId: payload.notificationId, phone: payload.phone, botId: senderBotId ?? null },
      '[NotificationQueue] Skipping send: phone is reachout-blocked (ack 463)',
    );
    await touchNotification(payload.notificationId, (id) =>
      db.updateNotification(id, {
        status: 'FAILED',
        lastError: 'reachout_restricted',
      }),
    );
    metrics.notificationsSent.inc({ status: 'FAILED' });
    if (payload.callbackUrl) {
      await enqueueNotificationWebhook({
        notificationId: payload.notificationId,
        phone: payload.phone,
        status: 'FAILED',
        callbackUrl: payload.callbackUrl,
        error: 'reachout_restricted',
      });
    }
    return;
  }

  await throttleSend(payload.phone, payload.trusted);
  let wireMessage = payload.message;
  if (!payload.skipColdFooter) {
    try {
      const isVerifiedForSender =
        senderBotId && typeof db.isUserVerifiedForBot === 'function'
          ? await db.isUserVerifiedForBot(payload.phone, senderBotId)
          : (await db.getUser(payload.phone))?.contactTrust === 'verified';
      if (!isVerifiedForSender) {
        const footer = (await operationalSettings.get('trustGate.coldContactFooter')).trim();
        const botPrompt =
          senderBot?.phone
            ? `Aktivasi ${senderBot.name}: https://wa.me/${senderBot.phone}?text=Halo`
            : '';
        const combinedFooter = [footer, botPrompt].filter(Boolean).join('\n');
        if (combinedFooter) {
          wireMessage = `${payload.message}\n\n${combinedFooter}`;
        }
      }
    } catch {
      // Never block delivery if footer lookup fails
    }
  }
  let waMsgId: string | null = null;
  try {
    const sent = (await wa.sendMessage(payload.phone, wireMessage, {
      lane: payload.priority ?? 'normal',
      ...(senderBotId ? { botId: senderBotId } : {}),
    })) as {
      key?: { id?: string | null };
    } | null;
    if (!sent) throw new Error('WhatsApp send failed');
    waMsgId = sent?.key?.id ?? null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await touchNotification(payload.notificationId, (id) =>
      db.updateNotification(id, {
        status: 'FAILED',
        lastError: msg.slice(0, 4000),
      }),
    );
    metrics.notificationsSent.inc({ status: 'FAILED' });
    if (payload.callbackUrl) {
      await enqueueNotificationWebhook({
        notificationId: payload.notificationId,
        phone: payload.phone,
        status: 'FAILED',
        callbackUrl: payload.callbackUrl,
        error: msg.slice(0, 4000),
      });
    }
    throw err;
  }

  // Store the WA message-id scoped to the sending bot so the async 463 ack handler can reconcile it.
  if (waMsgId) {
    const ttlMs = Math.max(60_000, payload.expiresAtMs - Date.now());
    setNotificationMsgId(waMsgId, payload.notificationId, ttlMs, senderBotId).catch(
      (e: unknown) => {
        logger.warn(
          { e, waMsgId, botId: senderBotId ?? null },
          '[NotificationQueue] Failed storing notification msgid map',
        );
      },
    );
  }

  const sentAt = new Date();
  await touchNotification(payload.notificationId, (id) =>
    db.updateNotification(id, { status: 'SENT', sentAt }),
  );
  metrics.notificationsSent.inc({ status: 'SENT' });

  if (payload.callbackUrl) {
    await enqueueNotificationWebhook({
      notificationId: payload.notificationId,
      phone: payload.phone,
      status: 'SENT',
      callbackUrl: payload.callbackUrl,
      sentAtIso: sentAt.toISOString(),
    });
  }
}

/** The application's own secret, else the server's; empty when neither is set. Intake asks the same question. */
export async function resolveWebhookSigningSecret(apiKeyId: string | null | undefined): Promise<string> {
  const keyRow = apiKeyId ? await db.findApiKeyForWebhook(apiKeyId) : null;
  if (keyRow?.webhookSecretEnc) {
    try {
      return decryptWebhookSecret(keyRow.webhookSecretEnc);
    } catch (err) {
      logger.error(
        { err, apiKeyId },
        '[NotificationWebhook] Failed to decrypt per-app webhook secret; refusing fallback to global secret',
      );
      throw new WebhookSecretUnreadableError('webhook_secret_unreadable', { cause: err });
    }
  }
  return env.NOTIFY_WEBHOOK_SECRET.trim();
}

async function processNotificationWebhookJob(
  job: Job<NotificationWebhookJobPayload>,
): Promise<void> {
  const payload = job.data;
  const notification = await db.getNotification(payload.notificationId);
  const secret = await resolveWebhookSigningSecret(notification?.createdByApiKeyId);
  if (!secret) {
    logger.warn(
      { notificationId: payload.notificationId },
      '[NotificationWebhook] Webhook signing secret empty; skipping',
    );
    return;
  }

  const bodyPayload = buildNotificationWebhookPayload({
    id: payload.notificationId,
    phone: payload.phone,
    status: payload.status,
    sentAt: payload.sentAtIso ? new Date(payload.sentAtIso) : null,
    error: payload.error ?? null,
  });
  const body = JSON.stringify(bodyPayload);
  const signature = signNotificationWebhookBody(body, secret);
  const attempt = (job.attemptsMade ?? 0) + 1;

  // SSRF guard: re-validate at delivery time (payloads can be replayed and DNS
  // can change since the request was accepted). A blocked target is permanent —
  // record it and return without throwing so BullMQ does not retry.
  let target: URL;
  try {
    target = await assertPublicHttpUrl(
      payload.callbackUrl,
      env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS,
    );
  } catch (err) {
    if (err instanceof UnsafeCallbackUrlError) {
      metrics.notificationWebhook.inc({ result: 'blocked' });
      logger.warn(
        { notificationId: payload.notificationId, reason: err.reason },
        '[NotificationWebhook] blocked unsafe callback url',
      );
      await db.recordNotificationWebhookResult(payload.notificationId, {
        callbackStatus: 'blocked',
        callbackAttempts: (job.attemptsMade ?? 0) + 1,
        callbackedAt: new Date(),
      });
      return;
    }
    if (err instanceof CallbackDnsUnavailableError) {
      // Transient: record like a failed delivery attempt and let BullMQ retry.
      metrics.notificationWebhook.inc({ result: 'failed' });
      await db.recordNotificationWebhookResult(payload.notificationId, {
        callbackStatus: 'failed',
        callbackAttempts: attempt,
      });
    }
    throw err;
  }

  let callbackStatus = 'failed';
  const startedAt = Date.now();
  try {
    const res = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': signature,
        'X-Notification-Id': payload.notificationId,
      },
      body,
      // Never follow redirects — a 3xx Location is an SSRF bypass. A redirect
      // response is not res.ok, so the check below treats it as a failure.
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      callbackStatus = 'delivered';
      metrics.notificationWebhook.inc({ result: 'delivered' });
      metrics.notificationWebhookLatency.observe({ result: 'delivered' }, (Date.now() - startedAt) / 1000);
    } else {
      metrics.notificationWebhook.inc({ result: 'http_error' });
      metrics.notificationWebhookLatency.observe({ result: 'http_error' }, (Date.now() - startedAt) / 1000);
      throw new Error(`Webhook HTTP ${res.status}`);
    }
  } catch (err) {
    metrics.notificationWebhook.inc({ result: 'failed' });
    metrics.notificationWebhookLatency.observe({ result: 'failed' }, (Date.now() - startedAt) / 1000);
    await db.recordNotificationWebhookResult(payload.notificationId, {
      callbackStatus,
      callbackAttempts: attempt,
    });
    throw err;
  }

  await db.recordNotificationWebhookResult(payload.notificationId, {
    callbackStatus,
    callbackAttempts: attempt,
    callbackedAt: new Date(),
  });
}

export function startNotificationWorker(): Worker<NotificationJobPayload> {
  if (notificationWorkerInstance) return notificationWorkerInstance;
  notificationWorkerInstance = new Worker<NotificationJobPayload>(
    NOTIFICATION_QUEUE_NAME,
    async (job, token) => {
      await processNotificationJob(job, token);
    },
    {
      connection: duplicateRedis(),
      prefix: BULLMQ_PREFIX,
      concurrency: Math.max(1, env.OUTBOUND_CONCURRENCY),
    },
  );
  notificationWorkerInstance.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id }, '[NotificationQueue] Job failed');
    const payload = job?.data;
    if (!payload?.notificationId) return;
    const msg = err instanceof Error ? err.message : String(err);
    void (async () => {
      await db
        .markNotificationFailedIfStillQueued(payload.notificationId, msg)
        .catch((e: unknown) => {
          logger.warn(
            { e, notificationId: payload.notificationId },
            '[NotificationQueue] markNotificationFailedIfStillQueued failed',
          );
        });
      if (!payload.callbackUrl) return;
      const row = await db.getNotification(payload.notificationId);
      if (!row || row.status !== 'FAILED') return;
      await enqueueNotificationWebhook({
        notificationId: payload.notificationId,
        phone: payload.phone,
        status: 'FAILED',
        callbackUrl: payload.callbackUrl,
        error: row.lastError ?? msg.slice(0, 4000),
      });
    })().catch((e: unknown) => {
      logger.warn(
        { e, notificationId: payload.notificationId },
        '[NotificationQueue] failed-handler follow-up failed',
      );
    });
  });
  return notificationWorkerInstance;
}

export function shouldCountWebhookExhausted(attempts: number, maxAttempts: number): boolean {
  return attempts >= maxAttempts;
}

export function startNotificationWebhookWorker(): Worker<NotificationWebhookJobPayload> {
  if (webhookWorkerInstance) return webhookWorkerInstance;
  webhookWorkerInstance = new Worker<NotificationWebhookJobPayload>(
    NOTIFICATION_WEBHOOK_QUEUE_NAME,
    async (job) => {
      await processNotificationWebhookJob(job);
    },
    {
      connection: duplicateRedis(),
      prefix: BULLMQ_PREFIX,
      concurrency: 2,
    },
  );
  webhookWorkerInstance.on('failed', (job, err) => {
    if (job && shouldCountWebhookExhausted(job.attemptsMade, job.opts.attempts ?? 1)) {
      metrics.notificationWebhookExhausted.inc();
    }
    logger.error({ err, jobId: job?.id }, '[NotificationWebhook] Job failed');
  });
  return webhookWorkerInstance;
}

export async function closeNotificationQueue(): Promise<void> {
  if (notificationWorkerInstance) {
    await notificationWorkerInstance.close();
    notificationWorkerInstance = null;
  }
  if (webhookWorkerInstance) {
    await webhookWorkerInstance.close();
    webhookWorkerInstance = null;
  }
  if (notificationQueueInstance) {
    await notificationQueueInstance.close();
    notificationQueueInstance = null;
  }
  if (webhookQueueInstance) {
    await webhookQueueInstance.close();
    webhookQueueInstance = null;
  }
}

export async function pauseNotificationWorker(): Promise<void> {
  if (notificationWorkerInstance) await notificationWorkerInstance.pause();
}

export async function resumeNotificationWorker(): Promise<void> {
  if (notificationWorkerInstance) await notificationWorkerInstance.resume();
}

export async function enqueueNotification(params: {
  notificationId: string;
  phone: string;
  message: string;
  botId?: string;
  callbackUrl?: string | null;
  priority?: OutboundPriority;
  trusted?: boolean;
  skipColdFooter?: boolean;
  /** Redis drops the job, with its text, as soon as it is sent, expired or failed. */
  sensitive?: boolean;
}): Promise<void> {
  const [slot, slaMs] = await Promise.all([
    allocateWaveSlot({ priority: params.priority ?? 'normal' }),
    notificationSlaMs(),
  ]);
  const payload: NotificationJobPayload = {
    notificationId: params.notificationId,
    phone: params.phone,
    message: params.message,
    expiresAtMs: computeWaveRelativeExpiresAt(slot.scheduledReleaseAtMs, slaMs),
    ...(params.botId ? { botId: params.botId } : {}),
    callbackUrl: params.callbackUrl ?? null,
    priority: slot.lane,
    waveIndex: slot.waveIndex,
    scheduledReleaseAtMs: slot.scheduledReleaseAtMs,
    ...(params.trusted !== undefined ? { trusted: params.trusted } : {}),
    ...(params.skipColdFooter !== undefined ? { skipColdFooter: params.skipColdFooter } : {}),
  };
  const suffix = randomBytes(8).toString('hex');
  const safePhone = params.phone.replace(/:/g, '_');
  const jobId = `notify|${safePhone}|${params.notificationId}|${suffix}`;
  await getNotificationQueue().add('send', payload, {
    jobId,
    delay: slot.delayMs,
    priority: slot.bullPriority,
    ...(params.sensitive && { removeOnComplete: true, removeOnFail: true }),
  });
}

/**
 * Bulk-enqueue a broadcast message to multiple recipients via the notification
 * queue. Each recipient gets its own Notification record (persisted, retryable,
 * throttled, reachout-checked) instead of a fire-and-forget inline send.
 *
 * Returns the list of notification IDs enqueued (phones that were blocked or
 * cold are excluded by the caller before calling this).
 */
export async function enqueueBroadcast(params: {
  phones: string[];
  message: string;
  botId?: string;
}): Promise<{ enqueued: number; notificationIds: string[] }> {
  const batchId = randomBytes(6).toString('hex');
  const senderBotId = params.botId ?? (await resolveDefaultSenderBotId());
  const notificationIds: string[] = [];
  for (const phone of params.phones) {
    const row = await db.createNotificationQueued({
      phone,
      message: params.message,
      idempotencyKey: `blast-${batchId}-${phone}`,
      botId: senderBotId,
    });
    notificationIds.push(row.id);
    await enqueueNotification({
      notificationId: row.id,
      phone,
      message: params.message,
      botId: senderBotId,
      priority: 'normal',
      skipColdFooter: true,
    });
  }
  return { enqueued: notificationIds.length, notificationIds };
}

/** Test seam (audit C2): integration tests drive the processor directly with a stubbed transport. */
export const _test = {
  processNotificationJob,
  processNotificationWebhookJob,
  setBotUnavailableRecheckDelayMs(ms: number) {
    botUnavailableRecheckDelayMs = Math.max(20, ms);
  },
  getNotificationWorkerInstance: () => notificationWorkerInstance,
  getWebhookWorkerInstance: () => webhookWorkerInstance,
};
