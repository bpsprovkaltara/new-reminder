import { Queue, Worker, type Job } from 'bullmq';
import { duplicateRedis } from '../infra/redis';
import { throttleOutboundPerPhone } from '../infra/outbound-throttle';
import { env } from '../config/env';
import * as db from '../db/database';
import { wa } from '../modules/whatsapp';
import { enqueueWebhook } from './webhook-queue';
import { logQueue as logger } from '../logger';
import { metrics } from '../metrics';

export const NOTIFICATION_QUEUE_NAME = 'notification-outbound';

export type NotificationJobPayload = {
  kind: 'notification';
  notificationId: string;
  phone: string;
  externalId: string | null;
  ref: string | null;
  message: string;
  expiresAtMs: number;
  webhookUrl: string | null;
  webhookSecret: string | null;
};

function throttleMs(): number {
  if (env.THROTTLE_PROFILE === 'trusted') {
    return env.THROTTLE_MIN_MS_TRUSTED + Math.floor(Math.random() * (env.THROTTLE_JITTER_MS_TRUSTED + 1));
  }
  return env.THROTTLE_MIN_MS + Math.floor(Math.random() * (env.THROTTLE_JITTER_MS + 1));
}

async function processNotificationJob(job: Job<NotificationJobPayload>): Promise<void> {
  const { notificationId, phone, externalId, ref, message, expiresAtMs, webhookUrl, webhookSecret } = job.data;
  const bullJobId = job.id != null ? String(job.id) : undefined;

  if (bullJobId) {
    await db.updateNotification(notificationId, { bullJobId }).catch(() => {});
  }

  if (Date.now() > expiresAtMs) {
    logger.warn({ notificationId }, '[NotifQueue] Job expired (SLA), marking FAILED');
    await db.updateNotification(notificationId, {
      status: 'FAILED',
      lastError: 'sla_expired',
    }).catch(() => {});
    return;
  }

  if (!wa.getIsReady()) {
    throw new Error('WhatsApp not ready');
  }

  await throttleOutboundPerPhone(phone, throttleMs());

  let sendError: string | null = null;
  try {
    const sent = await wa.sendMessage(phone, message);
    if (!sent) throw new Error('WhatsApp send returned null');
  } catch (err) {
    sendError = err instanceof Error ? err.message : String(err);
  }

  const now = new Date();
  if (sendError) {
    await db.updateNotification(notificationId, {
      status: 'FAILED',
      lastError: sendError.slice(0, 4000),
    }).catch(() => {});
    if (webhookUrl) {
      await enqueueWebhook({
        notificationId,
        webhookUrl,
        webhookSecret,
        phone,
        externalId,
        ref,
        status: 'FAILED',
        sentAt: null,
        attempt: 1,
      });
    }
    metrics.remindersSent.inc({ kind: 'notification_failed' });
    throw new Error(sendError);
  }

  await db.updateNotification(notificationId, {
    status: 'SENT',
    sentAt: now,
    ...(webhookUrl ? { webhookStatus: 'PENDING' } : {}),
  }).catch(() => {});

  if (webhookUrl) {
    await enqueueWebhook({
      notificationId,
      webhookUrl,
      webhookSecret,
      phone,
      externalId,
      ref,
      status: 'SENT',
      sentAt: now.toISOString(),
      attempt: 1,
    });
  }

  metrics.remindersSent.inc({ kind: 'notification_sent' });
  logger.info({ notificationId, phone }, '[NotifQueue] Notification sent');
}

let workerInstance: Worker<NotificationJobPayload> | null = null;
let queueInstance: Queue<NotificationJobPayload> | null = null;

export function getNotificationQueue(): Queue<NotificationJobPayload> {
  if (!queueInstance) {
    queueInstance = new Queue<NotificationJobPayload>(NOTIFICATION_QUEUE_NAME, {
      connection: duplicateRedis(),
    });
  }
  return queueInstance;
}

export function startNotificationWorker(): Worker<NotificationJobPayload> {
  if (workerInstance) return workerInstance;
  workerInstance = new Worker<NotificationJobPayload>(
    NOTIFICATION_QUEUE_NAME,
    async (job) => {
      await processNotificationJob(job);
    },
    {
      connection: duplicateRedis(),
      concurrency: Math.max(1, env.OUTBOUND_CONCURRENCY),
    },
  );
  workerInstance.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id }, '[NotifQueue] Job failed');
    const notificationId = job?.data?.notificationId;
    if (notificationId) {
      const msg = err instanceof Error ? err.message : String(err);
      void db.updateNotification(notificationId, { status: 'FAILED', lastError: msg.slice(0, 4000) }).catch(() => {});
    }
  });
  return workerInstance;
}

export async function closeNotificationQueue(): Promise<void> {
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}

export async function enqueueNotification(params: {
  notificationId: string;
  phone: string;
  externalId: string | null;
  ref: string | null;
  message: string;
  webhookUrl: string | null;
  webhookSecret: string | null;
}): Promise<void> {
  const expiresAtMs = Date.now() + env.REMINDER_SLA_MINUTES * 60 * 1000;
  const payload: NotificationJobPayload = {
    kind: 'notification',
    notificationId: params.notificationId,
    phone: params.phone,
    externalId: params.externalId,
    ref: params.ref,
    message: params.message,
    expiresAtMs,
    webhookUrl: params.webhookUrl,
    webhookSecret: params.webhookSecret,
  };
  const jobId = `notification|${params.notificationId}`;
  await getNotificationQueue().add('send', payload, { jobId });
}
