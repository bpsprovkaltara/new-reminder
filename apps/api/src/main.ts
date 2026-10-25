import Fastify from 'fastify';
import { env } from './domain/config/env';
import { getStatusLabel, isSimulated } from './domain/config/time';
import { metrics } from './domain/metrics';
import * as db from './domain/db/database';
import { getRedisConnection, closeRedis } from './domain/infra/redis';
import { wa } from './domain/modules/whatsapp';
import { handleMessage, setPendingReminder } from './domain/modules/handler';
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
import { registerHealthRoutes, registerWaQrRoute } from './domain/web/routes/health';
import { logger } from './domain/logger';
import { runShutdown, type ShutdownStep } from './domain/infra/shutdown';

/** Under Docker's default 10s stop grace period, before SIGKILL. */
const SHUTDOWN_DEADLINE_MS = 8_000;

async function bootstrap(): Promise<void> {
  const role = env.REMINDER_ROLE;
  const needsWeb = role === 'web' || role === 'all';
  const needsScheduler = role === 'scheduler' || role === 'all';
  const needsWorker = role === 'worker' || role === 'all';

  if (!env.DATABASE_URL.trim()) throw new Error('DATABASE_URL is required');
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  logger.info(`[App] role=${role} | ${getStatusLabel()}`);

  let httpApp: ReturnType<typeof Fastify>;
  if (needsWeb) {
    if (env.SENTRY_DSN_WEB.trim()) {
      try {
        const Sentry = await import('@sentry/node');
        Sentry.init({ dsn: env.SENTRY_DSN_WEB, tracesSampleRate: 0.1 });
      } catch (err) {
        logger.warn({ error: err }, '[Web] Sentry init failed');
      }
    }
    httpApp = await buildWebApp();
  } else {
    httpApp = Fastify({ logger: false });
    await registerHealthRoutes(httpApp);
    if (needsWorker) await registerWaQrRoute(httpApp);
  }
  await httpApp.listen({ port: env.PORT, host: env.HEALTH_BIND });
  logger.info(`[Http] role=${role} listening on ${env.HEALTH_BIND}:${env.PORT}`);

  if (needsWorker) {
    onReminderSent((phone, reminderId) => {
      void setPendingReminder(phone, reminderId).catch((error: unknown) => {
        logger.warn({ error, reminderId }, '[App] setPendingReminder failed');
      });
    });
    wa.onMessage(async (msg) => {
      try {
        await handleMessage(msg);
      } catch (error) {
        metrics.handlerErrors.inc();
        logger.error({ error }, '[Handler] Error');
      }
    });
    wa.onReady(async () => {
      startReminderWorker();
      startNotificationWorker();
      startNotificationWebhookWorker();
      if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
        logger.error(
          '[Notify] NOTIFY_WEBHOOK_SECRET is empty — status callbacks DISABLED; callers will never receive SENT/FAILED updates',
        );
      }
    });
    wa.createClient();
  }

  if (needsScheduler) startScheduler();
  if (isSimulated()) logger.info('[App] Simulation enabled.');

  let shuttingDown = false;
  const shutdown = async (exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    // HTTP first so no request re-opens a closed queue; workers drain while WhatsApp is still up.
    const steps: ShutdownStep[] = [{ label: 'close http', run: () => httpApp.close() }];
    if (needsScheduler) steps.push({ label: 'stop scheduler', run: stopScheduler });
    if (needsWeb || needsWorker) {
      steps.push({ label: 'close reminder queue', run: closeReminderQueue });
      steps.push({ label: 'close notification queue', run: closeNotificationQueue });
    }
    if (needsWorker) steps.push({ label: 'close whatsapp', run: () => wa.shutdown() });
    steps.push({ label: 'close redis', run: closeRedis });
    steps.push({ label: 'close db', run: () => db.close() });
    const finished = await runShutdown(steps, SHUTDOWN_DEADLINE_MS);
    process.exit(finished ? exitCode : 1);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  process.on('unhandledRejection', (reason) => {
    logger.error({ error: reason }, '[App] Unhandled rejection; shutting down');
    void shutdown(1);
  });
  process.on('uncaughtException', (error) => {
    logger.error({ error }, '[App] Uncaught exception; shutting down');
    void shutdown(1);
  });
}

bootstrap().catch((error: unknown) => {
  logger.error({ error }, '[App] Boot failed');
  process.exit(1);
});
