import { Queue, Worker, type Job } from 'bullmq';
import { duplicateRedis } from '../infra/redis';
import { env } from '../config/env';
import * as db from '../db/database';
import { dispatchWebhook, type WebhookPayload } from '../services/webhook-dispatch.service';
import { logQueue as logger } from '../logger';

export const WEBHOOK_QUEUE_NAME = 'webhook-outbound';

export type WebhookJobPayload = {
  notificationId: string;
  webhookUrl: string;
  webhookSecret: string | null;
  phone: string;
  externalId: string | null;
  ref: string | null;
  status: 'SENT' | 'FAILED';
  sentAt: string | null;
  attempt: number;
};

let workerInstance: Worker<WebhookJobPayload> | null = null;
let queueInstance: Queue<WebhookJobPayload> | null = null;

export function getWebhookQueue(): Queue<WebhookJobPayload> {
  if (!queueInstance) {
    queueInstance = new Queue<WebhookJobPayload>(WEBHOOK_QUEUE_NAME, {
      connection: duplicateRedis(),
    });
  }
  return queueInstance;
}

export async function enqueueWebhook(params: Omit<WebhookJobPayload, 'attempt'> & { attempt?: number }): Promise<void> {
  const attempt = params.attempt ?? 1;
  const payload: WebhookJobPayload = { ...params, attempt };
  const jobId = `webhook|${params.notificationId}|${attempt}`;
  await getWebhookQueue().add('deliver', payload, { jobId });
}

async function processWebhookJob(job: Job<WebhookJobPayload>): Promise<void> {
  const { notificationId, webhookUrl, webhookSecret, phone, externalId, ref, status, sentAt, attempt } = job.data;

  const payload: WebhookPayload = {
    notificationId,
    status,
    phone,
    externalId,
    ref,
    sentAt,
    timestamp: new Date().toISOString(),
  };

  const result = await dispatchWebhook(webhookUrl, webhookSecret, payload);

  if (result.ok) {
    await db.updateNotification(notificationId, {
      webhookStatus: 'DELIVERED',
      webhookAttempts: attempt,
      webhookLastAt: new Date(),
      webhookLastError: null,
    });
    logger.info({ notificationId, attempt }, '[Webhook] Delivered');
    return;
  }

  const newAttempts = attempt;
  await db.updateNotification(notificationId, {
    webhookAttempts: newAttempts,
    webhookLastAt: new Date(),
    webhookLastError: result.error.slice(0, 2000),
  });

  if (attempt < env.WEBHOOK_MAX_RETRIES) {
    const delay = env.WEBHOOK_RETRY_BASE_MS * Math.pow(2, attempt - 1);
    logger.warn({ notificationId, attempt, delay, error: result.error }, '[Webhook] Delivery failed, retrying');
    await getWebhookQueue().add('deliver', { ...job.data, attempt: attempt + 1 }, {
      jobId: `webhook|${notificationId}|${attempt + 1}`,
      delay,
    });
  } else {
    await db.updateNotification(notificationId, { webhookStatus: 'FAILED' });
    logger.error({ notificationId, attempt, error: result.error }, '[Webhook] All retries exhausted');
  }
}

export function startWebhookWorker(): Worker<WebhookJobPayload> {
  if (workerInstance) return workerInstance;
  workerInstance = new Worker<WebhookJobPayload>(
    WEBHOOK_QUEUE_NAME,
    async (job) => {
      await processWebhookJob(job);
    },
    {
      connection: duplicateRedis(),
      concurrency: 5,
    },
  );
  workerInstance.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id }, '[Webhook] Job failed');
  });
  return workerInstance;
}

export async function closeWebhookQueue(): Promise<void> {
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}
