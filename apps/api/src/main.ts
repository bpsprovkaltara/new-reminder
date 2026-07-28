import Fastify from 'fastify';
import { env } from './domain/config/env';
import { getStatusLabel, isSimulated } from './domain/config/time';
import { metrics } from './domain/metrics';
import * as db from './domain/db/database';
import { getRedisConnection, closeRedis } from './domain/infra/redis';
import { wa } from './domain/modules/whatsapp';
import {
  clearPendingStates,
  handleMessage,
  setPendingReminder,
} from './domain/modules/handler';
import {
  onReminderSent,
  startScheduler,
  stopScheduler,
} from './domain/modules/scheduler';
import {
  startReminderWorker,
  closeReminderQueue,
} from './domain/queues/reminder-queue';
import {
  startNotificationWorker,
  startNotificationWebhookWorker,
  closeNotificationQueue,
} from './domain/queues/notification-queue';
import { buildWebApp } from './domain/web/server';
import { registerHealthRoutes } from './domain/web/routes/health';

async function bootstrap(): Promise<void> {
  const role = env.REMINDER_ROLE;
  const needsWeb = role === 'web' || role === 'all';
  const needsScheduler = role === 'scheduler' || role === 'all';
  const needsWorker = role === 'worker' || role === 'all';

  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  console.log(`[App] role=${role} | ${getStatusLabel()}`);

  let httpApp: ReturnType<typeof Fastify>;
  if (needsWeb) {
    if (env.SENTRY_DSN_WEB.trim()) {
      try {
        const Sentry = await import('@sentry/node');
        Sentry.init({ dsn: env.SENTRY_DSN_WEB, tracesSampleRate: 0.1 });
      } catch (err) {
        console.warn('[Web] Sentry init failed', err);
      }
    }
    httpApp = await buildWebApp();
  } else {
    httpApp = Fastify({ logger: false });
    await registerHealthRoutes(httpApp);
  }
  await httpApp.listen({ port: env.PORT, host: env.HEALTH_BIND });
  console.log(
    `[Http] role=${role} listening on ${env.HEALTH_BIND}:${env.PORT}`,
  );

  if (needsWorker) {
    onReminderSent((phone, reminderId) => {
      void setPendingReminder(phone, reminderId);
    });
    wa.onMessage(async (msg) => {
      try {
        await handleMessage(msg);
      } catch (error) {
        metrics.handlerErrors.inc();
        console.error('[Handler] Error', error);
      }
    });
    wa.onReady(async () => {
      startReminderWorker();
      startNotificationWorker();
      startNotificationWebhookWorker();
      if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
        console.error(
          '[Notify] NOTIFY_WEBHOOK_SECRET is empty — status callbacks DISABLED; callers will never receive SENT/FAILED updates',
        );
      }
    });
    wa.createClient();
  }

  if (needsScheduler) startScheduler();
  if (isSimulated()) console.log('[App] Simulation enabled.');

  const shutdown = async (): Promise<void> => {
    if (needsScheduler) stopScheduler();
    if (needsWorker) {
      await clearPendingStates();
      await wa.shutdown();
    }
    if (needsWeb || needsWorker) {
      await closeReminderQueue();
      await closeNotificationQueue();
    }
    await httpApp.close();
    await closeRedis();
    await db.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

bootstrap().catch((error) => {
  console.error('[App] Boot failed', error);
  process.exit(1);
});
